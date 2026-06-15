from fastapi import FastAPI, HTTPException
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel
import duckdb
import yaml
import time
import os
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

# ---------------------------------------------------------------------------
# DuckDB connection
# ---------------------------------------------------------------------------
conn = duckdb.connect()

def init_delta():
    try:
        conn.execute("INSTALL delta; LOAD delta;")
        return True
    except Exception as e:
        print(f"[warn] delta extension unavailable: {e}")
        print("[info] Direct parquet/csv queries still work via SQL")
        return False

def register_tables(delta_ok: bool):
    base_dir = CONFIG_FILE.parent
    for t in config.get("tables", []):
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

        if not registered:
            print(f"[skip] {name}: could not register (path may not exist yet)")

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
    if not req.sql.strip():
        raise HTTPException(status_code=400, detail="Empty query")

    t0 = time.perf_counter()
    try:
        cursor = conn.execute(req.sql)
        columns = [d[0] for d in (cursor.description or [])]
        rows = cursor.fetchmany(req.limit + 1)
    except Exception as e:
        raise HTTPException(status_code=400, detail=str(e))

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

@app.get("/api/tables")
async def get_tables():
    result = []
    for t in config.get("tables", []):
        name = t["name"]
        entry = {
            "name": name,
            "description": t.get("description", ""),
            "columns": [],
        }
        try:
            rows = conn.execute(f'DESCRIBE "{name}"').fetchall()
            entry["columns"] = [{"name": r[0], "type": r[1]} for r in rows]
        except Exception:
            pass
        result.append(entry)
    return result

@app.get("/api/health")
async def health():
    return {"status": "ok", "delta": delta_available, "rowLimit": ROW_LIMIT}

app.mount("/", StaticFiles(directory=str(Path(__file__).parent / "static"), html=True))

# ---------------------------------------------------------------------------
# Entrypoint
# ---------------------------------------------------------------------------
if __name__ == "__main__":
    import uvicorn
    port = config.get("port", 8000)
    print(f"\n  Lake Query running at http://localhost:{port}\n")
    uvicorn.run("app:app", host="0.0.0.0", port=port, reload=True)
