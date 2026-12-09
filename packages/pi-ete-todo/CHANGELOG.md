# Changelog

## 1.0.0 — 2026-12-09

- Initial release.
- `todo` tool with `create`, `update`, `list`, `get`, `delete`, and `clear` actions; task fields and parameter shape match the previous third-party tool.
- Branch-safe state: every mutation appends a `pi-ete-todo-state` snapshot, replayed on session start, compaction, and tree navigation. Legacy `rpiv-todo-state` entries are still read.
- `/todos` command: a static TUI overlay, a grouped notification in RPC hosts, and plain output headless.
- Live `pi-ete-todo` widget above the composer in TUI and RPC hosts, cleared when no open tasks remain.
- Reducer enforces at most one `in_progress` task per owner.