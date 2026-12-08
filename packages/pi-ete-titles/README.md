# pi-ete-titles

Session titles for [Pi](https://github.com/earendil-works/pi-coding-agent): `/title` names the current
session with a model call, `/title-settings` configures automatic titling and the model used for it.

Naming a chat is a short classification task — it does not need the session's main model. Point
`/title-settings model` at a cheap one and let the expensive model do the actual work.

## Commands

### `/title`

- No arguments: generates a title for the session, or **regenerates** it when one already exists.
- `/title <text>`: sets the text as the title directly, no model call.

The transcript sent to the title model is bounded: every user turn (capped), the opening of
assistant replies, the full last reply, and compaction summaries — within a total character budget
split between the session's opening and its end, so cost and latency stop tracking session length.
Tool calls and results are dropped.

### `/title-settings`

Interactive dialog when run without arguments (in UI hosts), or a summary when headless. Every
setting also has a scriptable argument form, for hosts that dispatch commands as text:

| Form | Effect |
| --- | --- |
| `/title-settings auto <on\|off>` | Global default: auto-title unnamed sessions |
| `/title-settings chat <on\|off\|inherit>` | Override for the current chat only |
| `/title-settings model <provider/model-id>` | Model used for titles |
| `/title-settings model clear` | Revert to the session's current model |
| `/title-settings show` | Print the current settings |

Per-chat overrides are stored as custom entries inside the session file, so they survive restarts
and follow forks.

## Automatic titling

After a turn settles on a session that has content but no name, a title is generated **in the
background** — it never blocks the turn. Sessions that already have a name (set manually, by the
host UI, or by a previous generation) are never renamed automatically; use `/title` to regenerate.

Auto-titling only runs in interactive hosts (TUI and RPC modes). Headless runs (`pi -p`, JSON mode,
subagent children, scheduled jobs) never trigger a background model call — a script must never be
surprised by one. `/title` itself still works headless when invoked explicitly.

Auto-titling can be switched off globally (`auto off`) or per chat (`chat off`).

## Configuration

Global settings live in `~/.pi/agent/titles.json` (or `$PI_CODING_AGENT_DIR/titles.json`,
overridden by `PI_TITLES_CONFIG`):

```json
{
  "auto": true,
  "model": "your-provider/cheap-model-id"
}
```

`model: null` (the default) uses the session's current model. When the configured model cannot be
found, the session model is used and a warning is shown.

Title requests are one-shot: short system prompt, single user turn, no tools, fresh session id, no
prompt caching, capped output, 90-second timeout. Token usage is recorded on the session under the
`pi-ete-titles` usage kind, so totals stay honest.

## Installation

```
pi install npm:pi-ete-titles
```

Requires the host to provide `@earendil-works/pi-agent-core`, `@earendil-works/pi-ai`, and
`@earendil-works/pi-coding-agent` (any Pi installation does).

## Credits

The title prompt, response parsing, thinking-level resolution, and transcript bounding are adapted
from [agegr/pi-web](https://github.com/agegr/pi-web) (MIT, Copyright (c) 2026 agegr).

## License

MIT — see [LICENSE](LICENSE).
