# pi-ete-scheduler

Scheduled headless [Pi](https://pi.dev) agents over systemd user timers. Conversational tools create, list, update, pause, resume, delete, trigger, and inspect recurring jobs; each run executes `pi -p` in its configured working directory and writes its final response to the systemd journal.

## Requirements

- Linux with systemd user services, `systemctl`, `journalctl`, and `systemd-analyze`
- Node.js 22.6 or newer and Pi available on the scheduler's `PATH`
- A running systemd user session; timers with `Persistent=true` run missed jobs after downtime when that user session starts

No `jq`, Paseo, mail service, or private model provider is required.

## Install

```bash
pi install npm:pi-ete-scheduler
/scheduler install
```

The install command writes a self-contained Node runner to `~/.local/bin/pi-ete-sched-run.mjs` and a service template to `~/.config/systemd/user/pi-ete-sched@.service`, then reloads systemd. Creating or resuming a schedule also ensures these resources exist. `/scheduler status` reports paths and defaults without changing anything.

Reload or restart long-lived Pi hosts after package installation. Remove the Pi package with `pi remove npm:pi-ete-scheduler`; existing timer units and schedule records are not deleted implicitly.

## Configuration and defaults

Schedules are JSON records in `~/.pi/agent/schedules`, with managed prompt text beside them. Each schedule gets a `pi-ete-sched-<id>.timer` user unit. Defaults come from the current environment: the host's IANA timezone, Pi's current default model, and the extension process's working directory. Set `PI_SCHEDULER_MODEL` to choose another default provider/model.

Advanced overrides are `PI_SCHEDULER_STORE`, `PI_SCHEDULER_UNITS_DIR`, `PI_SCHEDULER_RUNNER`, and `PI_SCHEDULER_PI` (the Pi executable used by the runner). `PI_CODING_AGENT_DIR` relocates the default schedule store with the rest of Pi's configuration.

## Tools

| Tool | Purpose |
| --- | --- |
| `schedule_list` | Show enabled state, calendar, model, cwd, next run, last result, and prompt path |
| `schedule_create` | Create from inline `prompt` or referenced `promptFile`, with cron or native OnCalendar syntax |
| `schedule_update` | Change prompt, cadence, timezone, cwd, model, thinking, names, or enabled state |
| `schedule_pause` / `schedule_resume` | Disable/enable the timer while preserving configuration and history |
| `schedule_delete` | Remove the timer, record, and only a prompt file inside the managed store; requires `confirm: true` |
| `schedule_run` | Start a oneshot run immediately without changing cadence |
| `schedule_logs` | Read bounded journal output, including the agent's final response and errors |

Five-field cron supports `*`, numbers, comma lists, ranges, and `*/n`. Month restrictions and simultaneous day-of-month/day-of-week restrictions are rejected because their semantics need a native OnCalendar expression. Every generated or supplied calendar is validated with `systemd-analyze calendar` before installation.

## Operations and security

Scheduled prompts execute with the same user permissions as Pi and can run while nobody is watching. Treat prompt files, model choice, working directory, and extension loadout as code deployment. Review jobs before arming them. Logs may contain sensitive prompt or tool output; protect journal access accordingly. The runner invokes Pi directly without a shell and does not interpolate prompt text into a command line.

Failure notification is deliberately not hard-coded. Add your own systemd drop-in or monitoring around `pi-ete-sched@<id>.service` if email or another alert channel is desired.

## Tests

```bash
npm test
```

Tests cover cron conversion, unsupported forms, and the packaged runner against synthetic schedule files and a fake Pi executable. They do not install units or alter real schedules. Validate an actual timer in a dedicated user session before relying on it.

## License

MIT
