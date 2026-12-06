# Changelog

## [1.0.0] - 2026-12-06

Initial public release.

- Registers one compact tool per specialist agent defined in the configured agents directory (`PI_SPECIALISTS_AGENTS_DIR`, else `~/.agents`). Each call runs a headless Pi child with the agent's system prompt, tool allowlist, and optional model and thinking overrides.
- Streams the child's final message with a per-agent output cap, credits child token usage to the parent, and kills the whole child process tree when the call is aborted.
- `/specialist` browses the roster and reads prompts, `/specialist <name>` opens one, and `/specialist <name> <task>` or `/specialist run <name> <task>` runs one.
- `/specialist install-example <quill|anvil>` copies a packaged example definition into the agents directory without overwriting an existing file.
- `/specialist delete <name>` deletes a loaded definition after interactive confirmation; `--yes` is the explicit noninteractive form. Deletion is restricted to the configured agents directory.
- Ships complete Quill and Anvil example definitions under `examples/`, with no hard-coded model.
