# pi-ete-variables

Static profile and optional clock variables for [Pi](https://pi.dev) system-prompt templates. The extension replaces `{{VARIABLE_NAME}}` placeholders in the custom prompt, appended prompt text, extension sections, prompt guidelines, and per-tool guidelines. Unknown placeholders remain untouched.

Substitution mutates Pi's structured `systemPromptOptions` in place. It never returns a forced replacement system prompt, so sections contributed by later extensions remain visible to the model.

## Install

```bash
pi install npm:pi-ete-variables
```

Reload or restart long-lived Pi hosts after installation. Remove with `pi remove npm:pi-ete-variables`.

## Configure

Create `~/.pi/agent/variables.json` with a flat JSON object. String, number, and boolean values are converted to text; null entries are ignored. Nested objects and invalid variable names are rejected with a visible error rather than silently blanking every variable.

```json
{
  "USER_NAME": "Ada",
  "USER_ROLE": "Researcher",
  "PROJECT_LANGUAGE": "English"
}
```

Then use `{{USER_NAME}}`, `{{USER_ROLE}}`, or `{{PROJECT_LANGUAGE}}` in `SYSTEM.md`, `APPEND_SYSTEM.md`, or another extension's prompt section. Set `PI_VARIABLES_FILE` to choose a different JSON file. With a custom Pi agent directory, the default file is beside that directory's `settings.json`.

Run `/variables` to inspect the file path, defined profile keys, and clock setting. The command reports keys rather than profile values.

## Optional clock variables

Set `PI_VARIABLES_TIME=1` to enable `{{CURRENT_DATE}}`, `{{CURRENT_TIME}}`, `{{CURRENT_WEEKDAY}}`, and `{{CURRENT_TIMEZONE}}`. They are **disabled by default** because values recomputed on every turn can invalidate provider prompt caches, especially when placed near the beginning of a system prompt. For cache-sensitive setups, prefer an on-demand time tool such as `pi-ete-time-and-weather`; its result lives at the conversation tail instead of changing the prompt prefix.

## Errors and privacy

Missing files simply produce an empty profile. Malformed JSON or invalid values leave the prompt unchanged and produce one warning per distinct error. Variable values may be included in model requests, so do not put API keys, passwords, or other secrets in this file.

## Tests

```bash
npm test
```

The suite covers substitution, profile validation, deterministic clock values, command registration, and non-destructive prompt composition using temporary files.

## License

MIT
