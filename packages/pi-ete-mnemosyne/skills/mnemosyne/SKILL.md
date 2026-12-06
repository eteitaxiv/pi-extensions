---
name: mnemosyne
description: Persist and recall memories across Pi sessions using Mnemosyne, a local-first SQLite-backed memory layer. Use when the user reveals preferences, constraints, or project facts that should survive sessions, or when starting work on a topic where prior context may help.
license: MIT
---

# Mnemosyne

[Mnemosyne](https://github.com/mnemosyne-oss/mnemosyne) is a local-first AI memory layer. It stores facts, preferences, and observations in a SQLite database on your machine and surfaces them with semantic search. No cloud. No API keys.

This skill ships with the local Pi extension at `~/.pi/agent/extensions/mnemosyne/` (a replacement for the unmaintained `@mnemosyne-oss/pi-mnemosyne` npm package).

## When to use Mnemosyne

- The user states a preference ("I like my tests in `tests/`", "Use `pnpm` not `npm`").
- You learn something about the user or project that will matter in future sessions.
- You discover a bug, gotcha, or workaround worth remembering.
- You are starting a task and want to recall prior related context.
- The user asks you to remember or forget something.

## Available tools

- `mnemosyne_remember` — Store a memory (content, optional source tag, optional importance 0.0–1.0).
- `mnemosyne_recall` — Search memories by semantic similarity. Returns **full, untruncated** content.
- `mnemosyne_forget` — Delete a memory by ID.
- `mnemosyne_stats` — Show memory statistics.
- `mnemosyne_sleep` — Consolidate old memories into summaries.

## Usage examples

Remember a preference:
```
Tool: mnemosyne_remember
content: "User prefers pytest with fixtures over unittest"
importance: 0.9
```

Recall relevant context before a task:
```
Tool: mnemosyne_recall
query: "testing preferences"
```

Remove outdated info:
```
Tool: mnemosyne_forget
id: "<memory-id-from-recall>"
```

Consolidate at the end of a big session:
```
Tool: mnemosyne_sleep
```

## Diagnosing zero-result recalls

If a natural-language query returns no results but `mnemosyne_stats` shows the memories exist, pass `explain: true` to `mnemosyne_recall`. The raw pipeline payload shows per-stage counts — `after_filter_count` much larger than `kept_count` means the lexical relevance gate culled the candidates, not that the data is missing. See the "Recall Tuning" section of the Mnemosyne configuration docs (docs/configuration.md in the mnemosyne-oss/mnemosyne repo) for the gate thresholds and the `MNEMOSYNE_POLYPHONIC_RECALL` escape hatch.

## Best practices

- Store concise, factual memories. Avoid dumping entire conversations.
- Use `importance` between 0.7 and 0.95 for facts that should persist.
- Recall before starting work on a new but related task.
- Forget stale or incorrect memories when the user corrects you.
- Run `mnemosyne_sleep` occasionally to compress old working memories.

## Installation

The extension requires the `mnemosyne` CLI on PATH:

```bash
pip install mnemosyne-memory
```

The extension itself lives at `~/.pi/agent/extensions/mnemosyne/` and is auto-discovered by Pi; no npm package is needed.
