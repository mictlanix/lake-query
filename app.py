from fastapi import FastAPI, HTTPException
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel
import duckdb
import yaml
import time
import os
import asyncio
from concurrent.futures import ThreadPoolExecutor
from decimal import Decimal
from datetime import date, datetime, time as time_type
from pathlib import Path

# ---------------------------------------------------------------------------
# Config
# ---------------------------------------------------------------------------
CONFIG_FILE = Path(__file__).parent / "config.yaml"

def load_config() -> dict:
    if CONFIG_FILE.exists():
        with open(CONFIG_FILE) as f:
            return yaml.safe_load(f) or {}
    return {}

config = load_config()
ROW_LIMIT = config.get("row_limit", 5000)
LAKE_DIR = Path(config["lake_dir"]) if config.get("lake_dir") else None
DESCRIPTIONS = {t["name"]: t.get("description", "") for t in config.get("tables", [])}

# ---------------------------------------------------------------------------
# Query scripts (persistence)
# ---------------------------------------------------------------------------
APP_DIR = Path(__file__).parent
PROJECT_ROOT = APP_DIR
SCRIPTS_DIR = APP_DIR / "sql-scripts"
SCRIPTS_DIR.mkdir(exist_ok=True)

# ---------------------------------------------------------------------------
# DuckDB connection
# ---------------------------------------------------------------------------
conn = duckdb.connect()
conn.execute("SET memory_limit='2GB'")
conn.execute("SET threads=2")

_executor = ThreadPoolExecutor(max_workers=1)
_query_running = False

# ---------------------------------------------------------------------------
# Read-only guardrail
# ---------------------------------------------------------------------------
# This tool is not exclusive to this project's lake — it must default to
# blocking any statement that could modify or destroy data. Only SELECT-shaped
# statements (SELECT, DESCRIBE, SHOW — all reported as StatementType.SELECT by
# DuckDB) and EXPLAIN are allowed while read-only is on. Defaults to ON at
# startup: fail-safe, not opt-in.
_READONLY_ALLOWED_TYPES = {duckdb.StatementType.SELECT, duckdb.StatementType.EXPLAIN}
_read_only = True

def _assert_read_only_compliant(sql: str):
    if not _read_only:
        return
    statements = conn.extract_statements(sql)
    for stmt in statements:
        if stmt.type not in _READONLY_ALLOWED_TYPES:
            raise HTTPException(
                status_code=403,
                detail=f"Read-only mode is ON — {stmt.type.name} is not allowed. "
                       f"Turn off Read-only to run this statement.",
            )

def init_delta():
    try:
        conn.execute("INSTALL delta; LOAD delta;")
        return True
    except Exception as e:
        print(f"[warn] delta extension unavailable: {e}")
        print("[info] Direct parquet/csv queries still work via SQL")
        return False

def discover_tables() -> list[dict]:
    """Scan LAKE_DIR live — any folder with a _delta_log is a table.
    This is the source of truth for what exists; config.yaml only supplies
    optional descriptions, so the tree never drifts from the lake contents."""
    if not LAKE_DIR or not LAKE_DIR.is_dir():
        return [{"name": t["name"], "path": t["path"]} for t in config.get("tables", [])]

    found = []
    for entry in sorted(LAKE_DIR.iterdir()):
        if entry.is_dir() and (entry / "_delta_log").is_dir():
            found.append({"name": entry.name, "path": str(entry)})
    return found

def register_tables(delta_ok: bool) -> list[str]:
    base_dir = CONFIG_FILE.parent
    registered_names = []
    for t in discover_tables():
        name = t["name"]
        raw_path = t["path"]
        path = str((base_dir / raw_path).resolve()) if not os.path.isabs(raw_path) else raw_path

        registered = False
        if delta_ok:
            try:
                conn.execute(f"CREATE OR REPLACE VIEW \"{name}\" AS SELECT * FROM delta_scan('{path}')")
                print(f"[delta] {name} → {path}")
                registered = True
            except Exception as e:
                print(f"[warn] delta_scan failed for {name}: {e}")

        if not registered:
            # Graceful fallback: try parquet glob, then csv glob
            for fmt, expr in [
                ("parquet", f"read_parquet('{path}/**/*.parquet')"),
                ("parquet", f"read_parquet('{path}/*.parquet')"),
                ("csv", f"read_csv_auto('{path}/*.csv')"),
            ]:
                try:
                    conn.execute(f"CREATE OR REPLACE VIEW \"{name}\" AS SELECT * FROM {expr}")
                    print(f"[{fmt}] {name} → {path}")
                    registered = True
                    break
                except Exception:
                    pass

        if registered:
            registered_names.append(name)
        else:
            print(f"[skip] {name}: could not register (path may not exist yet)")
    return registered_names

delta_available = init_delta()
register_tables(delta_available)

# ---------------------------------------------------------------------------
# Serialization
# ---------------------------------------------------------------------------
def _val(v):
    if v is None:
        return None
    if isinstance(v, bool):
        return v
    if isinstance(v, int):
        return v
    if isinstance(v, float):
        return v
    if isinstance(v, str):
        return v
    if isinstance(v, Decimal):
        return float(v)
    if isinstance(v, datetime):
        return v.isoformat()
    if isinstance(v, date):
        return v.isoformat()
    if isinstance(v, time_type):
        return str(v)
    # numpy / other numeric types
    try:
        return int(v)
    except (TypeError, ValueError):
        pass
    try:
        return float(v)
    except (TypeError, ValueError):
        pass
    return str(v)

# ---------------------------------------------------------------------------
# API
# ---------------------------------------------------------------------------
app = FastAPI(title="Lake Query")

class QueryRequest(BaseModel):
    sql: str
    limit: int = ROW_LIMIT

@app.post("/api/query")
async def execute_query(req: QueryRequest):
    global _query_running
    if not req.sql.strip():
        raise HTTPException(status_code=400, detail="Empty query")

    _assert_read_only_compliant(req.sql)

    def _run():
        cursor = conn.execute(req.sql)
        columns = [d[0] for d in (cursor.description or [])]
        rows = cursor.fetchmany(req.limit + 1)
        return columns, rows

    _query_running = True
    t0 = time.perf_counter()
    try:
        loop = asyncio.get_event_loop()
        columns, rows = await loop.run_in_executor(_executor, _run)
    except Exception as e:
        raise HTTPException(status_code=400, detail=str(e))
    finally:
        _query_running = False

    elapsed_ms = round((time.perf_counter() - t0) * 1000)
    truncated = len(rows) > req.limit
    if truncated:
        rows = rows[:req.limit]

    return {
        "columns": columns,
        "rows": [[_val(v) for v in row] for row in rows],
        "rowCount": len(rows),
        "truncated": truncated,
        "elapsed": elapsed_ms,
    }

@app.post("/api/cancel")
async def cancel_query():
    if _query_running:
        conn.interrupt()
    return {"cancelled": _query_running}

class ReadOnlyRequest(BaseModel):
    enabled: bool

@app.get("/api/readonly")
async def get_read_only():
    return {"enabled": _read_only}

@app.post("/api/readonly")
async def set_read_only(req: ReadOnlyRequest):
    global _read_only
    _read_only = req.enabled
    return {"enabled": _read_only}

@app.get("/api/tables")
async def get_tables():
    catalog_names = sorted({r[0] for r in conn.execute(
        "SELECT view_name FROM duckdb_views() WHERE NOT internal "
        "UNION SELECT table_name FROM duckdb_tables() WHERE NOT internal"
    ).fetchall()})

    result = []
    for name in catalog_names:
        entry = {
            "name": name,
            "description": DESCRIPTIONS.get(name, ""),
            "columns": [],
        }
        try:
            rows = conn.execute(f'DESCRIBE "{name}"').fetchall()
            entry["columns"] = [{"name": r[0], "type": r[1]} for r in rows]
        except Exception:
            continue
        result.append(entry)
    return result

@app.post("/api/reload")
async def reload_tables():
    global config, LAKE_DIR, DESCRIPTIONS
    config = load_config()
    LAKE_DIR = Path(config["lake_dir"]) if config.get("lake_dir") else None
    DESCRIPTIONS = {t["name"]: t.get("description", "") for t in config.get("tables", [])}
    registered = register_tables(delta_available)
    return {"status": "ok", "tableCount": len(registered)}

@app.get("/api/health")
async def health():
    return {"status": "ok", "delta": delta_available, "rowLimit": ROW_LIMIT}

# ---------------------------------------------------------------------------
# Query scripts (persistence)
# ---------------------------------------------------------------------------
def _resolve_script_path(raw_path: str) -> Path:
    p = Path(raw_path)
    resolved = p if p.is_absolute() else (PROJECT_ROOT / p)
    resolved = resolved.resolve()
    if resolved.suffix.lower() != ".sql":
        raise HTTPException(status_code=400, detail="Only .sql files are allowed")
    return resolved

def _display_path(resolved: Path) -> str:
    try:
        return str(resolved.relative_to(PROJECT_ROOT))
    except ValueError:
        return str(resolved)

class ScriptSaveRequest(BaseModel):
    path: str
    content: str

class ScriptAutosaveRequest(BaseModel):
    content: str

@app.get("/api/scripts")
async def list_scripts():
    entries = []
    for f in sorted(SCRIPTS_DIR.glob("*.sql")):
        stat = f.stat()
        entries.append({
            "path": _display_path(f),
            "name": f.name,
            "modified": datetime.fromtimestamp(stat.st_mtime).isoformat(),
        })
    return entries

@app.post("/api/scripts/autosave")
async def autosave_script(req: ScriptAutosaveRequest):
    ts = datetime.now().strftime("%Y%m%d-%H%M%S-%f")
    path = SCRIPTS_DIR / f"query-{ts}.sql"
    path.write_text(req.content, encoding="utf-8")
    return {"path": _display_path(path)}

@app.get("/api/scripts/content")
async def get_script_content(path: str):
    resolved = _resolve_script_path(path)
    if not resolved.exists():
        raise HTTPException(status_code=404, detail="Script not found")
    return {"content": resolved.read_text(encoding="utf-8")}

@app.post("/api/scripts/save")
async def save_script(req: ScriptSaveRequest):
    resolved = _resolve_script_path(req.path)
    resolved.parent.mkdir(parents=True, exist_ok=True)
    resolved.write_text(req.content, encoding="utf-8")
    return {"path": _display_path(resolved)}

@app.delete("/api/scripts")
async def delete_script(path: str):
    resolved = _resolve_script_path(path)
    if resolved.exists():
        resolved.unlink()
    return {"deleted": True}

@app.get("/api/scripts/suggest")
async def suggest_script_path(prefix: str = ""):
    raw = prefix or _display_path(SCRIPTS_DIR) + "/"
    candidate = Path(raw)
    abs_candidate = candidate if candidate.is_absolute() else (PROJECT_ROOT / candidate)

    is_dir_prefix = raw.endswith("/") or abs_candidate.is_dir()
    search_dir = abs_candidate if is_dir_prefix else abs_candidate.parent
    name_prefix = "" if is_dir_prefix else abs_candidate.name

    target_dir = search_dir
    if not target_dir.is_dir():
        return []

    suggestions = []
    try:
        for entry in sorted(target_dir.iterdir()):
            if not entry.name.startswith(name_prefix):
                continue
            if entry.is_dir():
                suggestions.append(_display_path(entry) + "/")
            elif entry.suffix.lower() == ".sql":
                suggestions.append(_display_path(entry))
    except PermissionError:
        pass
    return suggestions[:30]

app.mount("/", StaticFiles(directory=str(Path(__file__).parent / "static"), html=True))

# ---------------------------------------------------------------------------
# Entrypoint
# ---------------------------------------------------------------------------
if __name__ == "__main__":
    import uvicorn
    port = config.get("port", 8000)
    print(f"\n  Lake Query running at http://localhost:{port}\n")
    uvicorn.run("app:app", host="0.0.0.0", port=port, reload=True)
