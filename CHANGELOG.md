# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

## [0.1.0] - 2026-06-15

### Added

- FastAPI + DuckDB backend for querying Delta Lake, Parquet, and CSV files
- SQL editor with `Ctrl+Enter` / `⌘Enter` / `F5` keyboard shortcuts
- Sidebar showing registered tables and their columns
- Double-click table name to insert a `SELECT * FROM … LIMIT 100` snippet
- Click column name to insert it at the cursor position
- Sortable result grid with CSV export
- Resizable editor, results, and sidebar panes
- `config.yaml` for registering tables (absolute or relative paths)
- Configurable row limit and HTTP port via `config.yaml`
- Automatic fallback from Delta → Parquet glob → CSV when a path cannot be read as a Delta table
- `seed.py` script to generate a sample Delta table for local testing
- SpecKit companion extension and app data entries in `.gitignore`
