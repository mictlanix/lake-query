# Lake Query

A minimalist SQL IDE for querying Delta Lake tables, built on FastAPI + DuckDB.

## Screenshots

![Editor with SQL query](static/screenshots/01-overview.png)
*SQL editor with syntax highlighting and a registered table in the sidebar*

![Sidebar with column types](static/screenshots/02-sidebar-expanded.png)
*Expanding a table in the sidebar reveals column names and types*

![Query results grid](static/screenshots/03-query-results.png)
*Query results with row count, execution time, and CSV export*

## Requirements

- Python 3.13+
- [uv](https://docs.astral.sh/uv/)

## Setup

```bash
uv sync
```

To seed a sample Delta table for testing:

```bash
uv sync --extra seed
uv run python seed.py
```

## Configuration

Edit `config.yaml` to point at your Delta Lake:

```yaml
port: 8099        # HTTP port (default: 8000)
row_limit: 5000   # Max rows returned per query (default: 5000)
lake_dir: /data/delta                    # Directory scanned for tables

tables:
  - name: orders                         # Optional: description shown in the sidebar
    description: Customer orders
```

Any folder under `lake_dir` containing a `_delta_log` is registered automatically as a
table — the `tables:` list only supplies optional human-readable descriptions, it is
never the source of truth for what exists. Use the **rescan** button in the sidebar
(or `POST /api/reload`) to pick up new tables without restarting the app.

If `lake_dir` is not set, or a discovered path can't be read as a Delta table, the app
falls back to the explicit `tables:` list, then to a Parquet glob (`**/*.parquet`), then
to a CSV glob (`*.csv`).

## Run

```bash
uv run python app.py
```

Then open **http://localhost:8099** (or whatever port you set).

## Usage

| Action | How |
|---|---|
| Run query | `Ctrl+Enter` or `⌘Enter` or `F5` or the **Run** button |
| Run only part of a script | Select text first — Run executes just the selection |
| Browse tables | Click a table name in the sidebar to expand columns |
| Insert table name | Double-click a table name to insert it at the cursor |
| Insert column | Click a column name to insert it at the cursor |
| Sort results | Click any column header |
| Export results | Click **Export CSV** after a query runs |
| Resize panes | Drag the divider between editor and results, or the sidebar edge |
| Multiple scripts | Use the `+` button for new tabs; tabs scroll horizontally when they overflow |
| Save / Open scripts | `Ctrl+S` / `Ctrl+Shift+S` (Save As) / `Ctrl+O` (Open) — scripts persist as `.sql` files under `sql-scripts/`; unsaved tabs autosave on first run |

SQL comments (`--` and `/* */`) are fully supported in the editor.

## Read-only guardrail

This tool is meant to be pointed at any Delta Lake, not just a purpose-built sandbox —
by default it must not be able to modify or destroy data. The **Read-only** toggle in
the header (green = on, default at startup) restricts every query to
`SELECT` / `DESCRIBE` / `SHOW` / `EXPLAIN`; any other statement (`DROP`, `DELETE`,
`COPY`, `INSERT`, `ATTACH`, …) — even hidden behind a valid `SELECT` in a
multi-statement query — is rejected with `403`. Turning it off requires an explicit
confirmation, since it allows arbitrary SQL against the lake.

## Adding more tables

With `lake_dir` set, just rescan — no config or code changes needed. Without it,
append entries to the `tables:` list in `config.yaml` and restart the app.
