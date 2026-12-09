# Changelog

## 1.0.0 — 2026-12-09

- Initial release.
- `ask_user_question` tool with the established parameter shape: 1–4 questions, 2–4 options each, optional previews and multi-select.
- One-panel questionnaire in Pi Lounge through a versioned envelope (`⟦pi-ete-ask:v1⟧` / `⟦pi-ete-ask:answer:v1⟧`).
- Sequential `select`/`input` fallback for other RPC hosts and the terminal.
- Headless runs return `status: "unavailable"` immediately instead of blocking.
- Every call appends a `pi-ete-ask` record to the session file.