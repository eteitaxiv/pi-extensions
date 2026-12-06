# Changelog

## [1.0.0] - 2026-12-06

Initial public release.

- Selects a configured thinking level before eligible user prompts.
- Supports first-message and every-message scopes, protected manual levels, and low/high or custom target levels.
- Uses a registered classifier, the current chat model, or a fixed chat model, with optional source-specific API and endpoint overrides.
- Provides interactive and non-interactive configuration, secure `0600` credential storage, race protection, timeouts, and fail-open behavior.
- Adds no LLM tools or recurring system-prompt section.
