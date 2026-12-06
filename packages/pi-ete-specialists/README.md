# pi-ete-specialists

File-driven targeted subagents for [Pi](https://pi.dev). Every Markdown file in your agents directory becomes one compact tool: a call runs a fresh headless Pi child with that specialist's own system prompt and tool allowlist, streams its final answer back, and credits its token usage to the parent session. The model delegates self-contained briefs to a named specialist instead of carrying every persona's instructions in the main prompt.

```text
/specialist install-example quill      → quill.md lands in ~/.agents (never overwrites)
/reload                                → the quill tool is registered
"Use quill to write an essay on tides" → the model calls quill({ task })
/specialist quill Explain moonbows     → or you dispatch it directly
/specialist delete quill               → interactive confirmation, then the file is removed
```

## Requirements

- Pi with extension-package support. Loading was verified with Pi 1.8.0. The child isolation flag `--no-mcp` requires Pi 1.0.4 or newer.
- Node.js 22.6 or newer (the engine this package declares).
- A `pi` executable for the children. The extension reuses the running Pi's entry script with the same Node or Bun executable; if that cannot be identified it falls back to `pi` on `PATH`.
- Whatever the specialist needs: a configured model with credentials for the parent session, and any tools the definition allowlists (see [Tools named in definitions](#tools-named-in-definitions)).

The package declares `@earendil-works/pi-ai`, `@earendil-works/pi-coding-agent`, and `typebox` as peer dependencies with `"*"`. Pi supplies them; nothing is bundled.

## Install

```bash
pi install npm:pi-ete-specialists
```

The install command becomes valid with the package's npm release. Use `/reload` in hosts that support hot reload, or restart long-lived Pi hosts that load extensions only at process start. To remove the package, run `pi remove npm:pi-ete-specialists`. Specialist definitions in your agents directory are your files; uninstalling the package leaves them in place.

A fresh installation is inert until a definition exists: with an empty agents directory the extension registers no tools and only warns once on startup.

## Agent definitions

Definitions are Markdown files with frontmatter in the agents directory: `PI_SPECIALISTS_AGENTS_DIR` when set, else `~/.agents`.

```markdown
---
name: quill
description: One-liner shown to the model as the tool description.
tools: read, write, web_search, web_fetch, todo
model: provider/model-id          (optional; default: the parent session's model)
thinking: high                    (optional; default: the parent's thinking level)
outputMaxBytes: 20000             (optional; default: 16000, floor 512)
---
Full system prompt body. It replaces Pi's default system prompt in the child.
```

| Field | Required | Behavior |
| --- | --- | --- |
| `name` | no | Tool and command name. Letters, digits, `_`, `-`; must start with a letter. Defaults to the file name without `.md`. Names never contain path separators, and a specialist is only ever loaded from a file directly inside the agents directory. |
| `description` | yes | Shown to the model as the tool description. Files without one are skipped. |
| `tools` | no | Comma-separated allowlist for the child. Without it the child inherits the parent's active tools minus `subagent`, `compress`, and the specialist's own tool. |
| `model` | no | `provider/model-id` override. Omit it to follow whatever model the parent session uses; the packaged examples do. |
| `thinking` | no | Thinking level override for the child. |
| `outputMaxBytes` | no | Cap on the child's final message returned to the parent. Longer output is cut and ends with `[Output truncated]`. |

Loading rules: only `*.md` files are read, in file-name order; the body must be non-empty; the first file wins when two files claim the same `name`; every skipped file is reported once on startup. The roster is read when extensions load, so new, edited, or deleted definitions take effect after `/reload` or a restart, never mid-session.

### Tools named in definitions

`tools` must name tools that exist in the child. Pi's core built-in tools are `read`, `write`, `edit`, `bash`, `find`, `grep`, and `ls`; everything else (`web_search`, `web_fetch`, `todo`, …) comes from extensions you have installed. The Quill example allowlists `web_search`, `web_fetch`, and `todo`; adjust its `tools:` line to your setup. Children run with `--no-mcp`, so MCP tools are never available to a specialist.

## Tools

One tool per loaded specialist, named after it: `quill({ task })`, `anvil({ task })`, …

- **Parallel.** Several specialists can run at once; each is its own process.
- **Streaming.** The child's final assistant message is rendered while it is produced (capped at `outputMaxBytes`), then returned as the tool result.
- **Usage.** Input, output, cache, and cost counters reported by the child are added to the parent's usage for that call.
- **Failure.** A non-zero exit, an error stop, an empty answer, or an abort rejects the call with the child's error message or its last 8 KB / 100 lines of stderr.
- **Abort.** Aborting the call sends `SIGTERM` to the child's whole process group and `SIGKILL` three seconds later if it is still running (`taskkill /t` on Windows).

## Commands

The package registers one slash command. Pi matches specialist names case-insensitively. Messages are delivered through Pi notifications, which only the TUI and RPC modes display; in print and JSON mode the non-overlay forms below perform their work silently.

```text
/specialist                            Interactive overlay: browse the roster, read prompts.
                                       Without a dialog-capable UI: lists the roster as a notification.
/specialist <name>                     Opens that specialist's prompt in the overlay.
                                       Without a dialog-capable UI: shows its description.
/specialist <name> <task>              Steers the assistant: it resolves conversational references
                                       into a self-contained brief and calls the tool.
/specialist run <name> <task>          Same as above, for a specialist whose name is a reserved word.
/specialist install-example <quill|anvil>
                                       Copies a packaged example to <agents directory>/<name>.md.
/specialist delete <name> [--yes]      Deletes a loaded definition after confirmation.
```

Overlay keys: `↑`/`↓` or `j`/`k` move, `enter` opens a prompt, `pgup`/`pgdn` page, `g`/`G` jump to the ends, `esc`/`backspace` go back, `q` quits from the list.

`install-example`, `delete`, and `run` are reserved words: they are interpreted as subcommands before a specialist of that name is looked up. A specialist with such a name still works as a tool.

### `install-example`

`/specialist install-example quill` (or `anvil`) copies the packaged definition into the agents directory, creating the directory when missing. It never overwrites: if `<name>.md` already exists, nothing is written and the command says so. Remove or rename the existing file first — `/specialist delete <name> --yes` does that for a loaded copy. The example name is matched against the fixed list, so arbitrary names and path fragments are rejected. The new specialist is loaded on the next `/reload` or restart; the confirmation message says so.

### `delete`

`/specialist delete <name>` deletes the definition file of a **loaded** specialist, and only that file:

- The target is the file the specialist was loaded from, which must be a direct child of the agents directory — normally `<name>.md`; a differently named file counts when `name:` is set. Files elsewhere, names with separators or traversal, directories, and definitions that fail validation and therefore never loaded are refused.
- **Interactive sessions** (`hasUI`, i.e. the TUI and RPC modes) show a confirmation dialog naming the file. Declining keeps everything.
- **Noninteractive sessions** (`pi -p`, JSON mode, scripts) cannot show a dialog, so deletion is refused unless you pass the explicit form: `/specialist delete <name> --yes` (or `-y`). `--yes` also skips the dialog in an interactive session. Any other flag is a usage error and deletes nothing.
- A symbolic link inside the agents directory is unlinked itself; its target is never touched. A symlinked agents directory is followed normally.
- A missing file is reported as such and nothing else happens.

After a successful delete the specialist disappears from the overlay immediately, but **its tool stays registered until `/reload` or a restart** — Pi registers tools only while loading extensions. Until then the model could still call it; the call would run the child with the prompt loaded at startup. Restart or reload deliberately after deleting.

Print mode shows no notifications at all (Pi's print UI is silent), so `/specialist install-example` and `/specialist delete` report nothing there; rely on the file system or use an interactive or RPC session.

## Examples

Two complete definitions ship under `examples/`. Neither pins a model.

- **Quill** — long-form instructor-essayist. Researches any topic with web search and writes comprehensive, entertaining essays as Markdown files, returning a summary. Tools: `read, write, web_search, web_fetch, todo`. Output cap 100 KB so it can also deliver inline.
- **Anvil** — senior software engineer for bounded repository work: inspects, implements, tests, verifies, and reports changed files and remaining risks. Tools: `read, write, edit, bash, todo`. Output cap 20 KB.

```bash
pi -p '/specialist install-example quill'   # then /reload in your session
```

## Environment overrides

| Variable | Effect |
| --- | --- |
| `PI_SPECIALISTS_AGENTS_DIR` | Directory the definitions are loaded from and where `install-example` / `delete` operate. Relative paths resolve against the Pi process working directory. Default `~/.agents`. |
| `PI_SPECIALISTS_CHILD` | Internal. The extension sets it to `1` on every child it spawns so the child does not register specialist tools of its own. **Do not set it in the parent environment** — it disables the extension entirely. |

Children inherit the parent's complete environment plus `PI_SPECIALISTS_CHILD=1`.

## Privacy and process behavior

Each specialist call spawns a new operating-system process:

```text
<node or bun> <pi cli script> --mode json -p --no-session --no-skills --no-prompt-templates
    --no-context-files --no-mcp [--tools a,b,c | --no-tools] [--model p/m] [--thinking level]
    --system-prompt "<the specialist's prompt>"
```

- The brief travels on standard input, preceded by the current date. The system prompt is passed as one argument, so extremely large prompts (hundreds of kilobytes) can exceed the operating system's argument limit.
- The child runs in the session's working directory with your normal Pi configuration and credentials, so the brief, the specialist prompt, and everything the child reads or searches with its tools are sent to your configured model provider — exactly as if you had asked the parent session, but in a separate context.
- The child loads the agent's configured extensions (this one is a no-op there), but skills, prompt templates, context files, MCP servers, and session persistence are disabled for it. Its conversation is not saved.
- The child is detached into its own process group on POSIX so aborts can kill all of it. No shell is involved (`shell: false`); arguments are passed verbatim.
- Only the final assistant message (capped) and usage counters return to the parent. Standard error is kept for diagnostics and shown only when the call fails.

## Platform notes

- **POSIX (Linux, macOS):** children run detached; abort signals the process group.
- **Windows:** the process tree is terminated with `taskkill /pid <pid> /t [/f]`. The command line is limited to 32,767 characters, so keep specialist prompts well below 32 KB.
- **Bun:** a Bun virtual script path is not reused as the child entry; the extension resolves the Pi CLI script instead.
- **Agents directory on a network or synced folder:** deletion follows symlinked directories but refuses to delete a regular file whose real path lies outside the real agents directory.

## Tests

```bash
npm test
```

The 42 tests run with Node's built-in runner (`node --test`) on a Node release with type stripping enabled by default (22.18 or 23.6 and newer); they need no dependencies, credentials, or network. They cover definition parsing and loading, the child argument builder and JSON event reducer, the overlay, `install-example` and `delete` including confirmation, overwrite, traversal, and symlink handling, and that the packaged examples install and load without a hard-coded model. All fixtures are synthetic temporary directories; the only non-temporary input is the package's own `examples/`.

Spawning a child needs a configured model and makes a real provider request, so it is not covered by automated tests. `/specialist <name> <task>` in an interactive session is the manual check.

To check the extension through Pi's real loader from the repository root without touching your agent settings or `~/.agents`:

```bash
agents="$(mktemp -d)"
PI_SPECIALISTS_AGENTS_DIR="$agents" pi --agent-dir "$(mktemp -d)" --no-extensions \
  -e ./packages/pi-ete-specialists --no-session -p '/specialist install-example anvil'
ls "$agents"   # anvil.md
```

Print mode prints no notification for the command; the file is the confirmation.

## License

MIT
