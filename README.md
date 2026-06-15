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

Edit `config.yaml` to register your Delta Lake tables:

```yaml
port: 8099        # HTTP port (default: 8000)
row_limit: 5000   # Max rows returned per query (default: 5000)

tables:
  - name: orders                         # SQL name used in queries
    path: /data/delta/orders             # Absolute path to Delta table
    description: Customer orders         # Shown in the sidebar (optional)

  - name: events
    path: ./data/events                  # Relative paths are resolved from this file
```

Paths can be absolute or relative to the location of `config.yaml`.

If a path cannot be read as a Delta table, the app automatically falls back to
Parquet glob (`**/*.parquet`) and then CSV (`*.csv`).

## Run

```bash
uv run python app.py
```

Then open **http://localhost:8099** (or whatever port you set).

## Usage

| Action | How |
|---|---|
| Run query | `Ctrl+Enter` or `⌘Enter` or `F5` or the **Run** button |
| Browse tables | Click a table name in the sidebar to expand columns |
| Insert query | Double-click a table name to paste `SELECT * FROM … LIMIT 100` |
| Insert column | Click a column name to insert it at the cursor |
| Sort results | Click any column header |
| Export results | Click **Export CSV** after a query runs |
| Resize panes | Drag the divider between editor and results, or the sidebar edge |

SQL comments (`--` and `/* */`) are fully supported in the editor.

## Adding more tables

Append entries to the `tables` list in `config.yaml` and restart the app.
The server picks up the config at startup — no code changes needed.
