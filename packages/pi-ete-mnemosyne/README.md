# pi-ete-mnemosyne

Persistent, local-first AI memory for [Pi](https://pi.dev) through the [Mnemosyne](https://pypi.org/project/mnemosyne-memory/) command-line application. The package provides remember, semantic recall, forget, statistics, and consolidation tools plus a companion skill that teaches the agent when to use them.

This is an independent replacement for the unmaintained `pi-mnemosyne` 0.1.0 package. It fixes two concrete CLI-integration bugs: recall uses the machine-readable `--json` path rather than the display path that truncates memories to 150 characters, and store always passes an explicit source so an importance score cannot accidentally land in the source field.

## Requirements

Install Mnemosyne and make its CLI available on `PATH`:

```bash
pip install mnemosyne-memory
mnemosyne stats
```

Set `MNEMOSYNE_CLI` to an absolute executable path if necessary. Configure Mnemosyne's own storage and models according to its documentation; this extension does not manage those settings.

## Install

```bash
pi install npm:pi-ete-mnemosyne
```

Reload or restart long-lived Pi hosts after installation. Remove with `pi remove npm:pi-ete-mnemosyne`.

## Tools

| Tool | Purpose |
| --- | --- |
| `mnemosyne_remember` | Store content with an optional source and 0–1 importance |
| `mnemosyne_recall` | Semantic search with `top_k` and optional raw `explain` diagnostics; full content is returned |
| `mnemosyne_forget` | Permanently delete one memory by ID |
| `mnemosyne_stats` | Show database, memory-bank, and model statistics |
| `mnemosyne_sleep` | Consolidate working memories into long-term summaries; timeout is ten minutes |

`/mnemosyne` displays the CLI path, timeouts, and recall content cap. `MNEMOSYNE_RECALL_CONTENT_CAP` defaults to 10000 for agent-friendly full content and can be overridden in the environment. Ordinary calls time out after 120 seconds.

## Privacy and data safety

The extension invokes only the local CLI; it does not itself upload memories. Mnemosyne's configured embedding or inference backends may have their own network and privacy behavior. Memory content can include sensitive conversation details, so protect the Mnemosyne database and use `mnemosyne_forget` for deletion requests. Deletion and sleep are real operations against the configured database, not simulations.

## Tests

```bash
npm test
```

Tests use a synthetic CLI and temporary files to verify full-content formatting, JSON/explain arguments, explicit source/importance ordering, and configurable process execution. They do not access a real memory database.

## License

MIT
