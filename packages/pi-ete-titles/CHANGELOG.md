# Changelog

## 1.0.0 — 2026-12-08

- Initial release.
- `/title`: generate a session title, regenerate an existing one, or set one manually with `/title <text>`.
- `/title-settings`: configure automatic titling (global default and per-chat override) and the model used for generation.
- Auto-titling after the first settled turn of an unnamed session, in the background.
- Title generation runs as a one-shot request through the host model registry with request-time auth, per-message and transcript-level budgets, and a 90-second timeout.
- Title token usage is recorded on the session (`pi-ete-titles` usage entries).
