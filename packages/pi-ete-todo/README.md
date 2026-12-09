# pi-ete-todo

A task list for [Pi](https://github.com/earendil-works/pi-coding-agent): the `todo` tool for the
model, a `/todos` command for you, and a live widget above the composer. It replaces the
third-party `rpiv-todo` with the same tool name and parameter shape, so existing sessions and
habits keep working.

## Tool

`todo` accepts one `action` per call:

| Action | Purpose |
| --- | --- |
| `create` | One task via `subject`, or several independent tasks via `tasks[]` |
| `update` | Change `status`, fields, `owner`, `metadata`, or dependencies by `id` |
| `list` | All tasks, optionally filtered by `status`; hides deleted tasks unless `includeDeleted: true` |
| `get` | One task's details |
| `delete` | Tombstone a task |
| `clear` | Reset the list |

Tasks move `pending → in_progress → completed`, with `deleted` as a tombstone. `blockedBy`
expresses dependencies (`addBlockedBy` / `removeBlockedBy` merge on update); cycles and
self-blocks are rejected. At most one task per owner may be `in_progress` — starting another is
rejected until the current one is completed or paused.

Every mutation appends a `pi-ete-todo-state` snapshot to the session file. Replay on session
start, compaction, and tree navigation restores the list, including tasks created through
`ctx.executeTool` (codemode), which never appear as standalone tool results. Legacy
`rpiv-todo-state` entries are still read, so sessions created before the migration keep their
tasks.

## Command

`/todos` shows the current branch's tasks grouped by status:

- **TUI:** a static overlay; Enter or Escape closes it.
- **RPC hosts (Pi Lounge):** a grouped notification.
- **Headless:** plain stdout.

## Widget

In TUI and RPC hosts, every mutation updates a `pi-ete-todo` widget above the composer with the
open tasks. The widget clears itself when no pending or in-progress tasks remain. Lounge renders
these lines as a compact task card.

## Installation

```
pi install npm:pi-ete-todo
```

Requires the host to provide `@earendil-works/pi-coding-agent`, `@earendil-works/pi-tui`, and
`typebox` (any Pi installation does).

## License

MIT — see [LICENSE](LICENSE).