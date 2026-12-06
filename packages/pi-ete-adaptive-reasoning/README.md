# pi-ete-adaptive-reasoning

Selects Pi's thinking level before each eligible user prompt. The decision can come from a registered classifier, the current Pi chat model, or another configured chat model. The extension registers no LLM tools and adds no system-prompt section, so it adds no recurring tokens to the main conversation.

A fresh installation is **disabled**. Enabling it creates an additional decision-model request for each eligible prompt; classifier pricing, latency, and privacy therefore depend on the source you choose.

## Requirements

- Pi with extension-package support; verified with Pi 1.8.0
- Node.js 22.6 or newer
- A configured decision or chat model when the extension is enabled

## Install

```bash
pi install npm:pi-ete-adaptive-reasoning
```

Use `/reload` in hosts that support hot reload, or restart long-lived Pi hosts that load extensions only at process start. To remove it, run `pi remove npm:pi-ete-adaptive-reasoning`.

## Quick start

The default source is the current Pi chat model, and the default automatic choices are `low` and `high`:

```text
/adaptive-reasoning source current
/adaptive-reasoning targets low,high
/adaptive-reasoning enable
/adaptive-reasoning status
```

To use a registered classifier instead:

```text
/adaptive-reasoning source classifier provider/model-id
```

Run `/adaptive-reasoning` without arguments for the interactive settings menu. It covers enablement, scope, decision source, API key and base-URL overrides, automatic choices, protected levels, chat-decision reasoning, timeout, and a non-mutating test.

## Behavior

- **First-message mode**, the default, classifies only when the session branch has no earlier user message. Resuming an old chat does not make its next prompt first; retries, compaction, and extension-generated runs are never classified.
- **All-messages mode** classifies every real user prompt.
- Any Pi thinking levels can be configured as automatic choices. The default protected levels are `off`, `xhigh`, and `max`; when the current level is protected, no decision request is made and the level is left untouched.
- If the model or thinking level changes while the decision request is in flight, the automatic result is discarded. An explicit manual choice always wins that race.
- Missing models, malformed answers, API errors, aborts, and timeouts fail open: the existing level stays unchanged.
- A chat-model decision call uses low reasoning and at most 512 output tokens by default. Its reasoning level is configurable; `low` is safer than `off` for providers where `off` omits the effort parameter and therefore enables the provider's own default thinking.

## Command reference

```text
/adaptive-reasoning status
/adaptive-reasoning enable
/adaptive-reasoning disable
/adaptive-reasoning scope first
/adaptive-reasoning scope all
/adaptive-reasoning source current
/adaptive-reasoning source classifier provider/model-id
/adaptive-reasoning source chat provider/model-id
/adaptive-reasoning targets low,high
/adaptive-reasoning protect off,xhigh,max
/adaptive-reasoning api-key <key>
/adaptive-reasoning api-key clear
/adaptive-reasoning base-url https://example.com/v1
/adaptive-reasoning base-url clear
/adaptive-reasoning chat-reasoning low
/adaptive-reasoning timeout 15000
/adaptive-reasoning test Explain the difference between TCP and UDP.
```

`none` is accepted as an alias for `off`. Model references split on the first slash, so model IDs that themselves contain slashes work. A target level cannot also be protected; remove it from one list first.

## Configuration, credentials, and privacy

Registered Pi credentials are used by default. Optional API-key and base-URL overrides apply only to the selected decision source and reset when switching to a different source. Configuration is stored with mode `0600` at:

```text
~/.pi/agent/pi-adaptive-reasoning.json
```

For a custom agent directory, it lives beside that directory's `settings.json`. `PI_ADAPTIVE_REASONING_CONFIG` can override the file path for isolated tests.

Only the current prompt, capped at 16,000 characters, its image count, and whether prior conversation exists are sent to the decision endpoint. Conversation history and the images themselves are not sent. The current chat model is the default source, so enabling the extension without choosing another source means these prompt metadata go to that model's provider.

## Tests

```bash
npm test
```

The eighteen tests use mock providers and an isolated temporary configuration; they need no credential and make no live model request. To check the extension through Pi's real loader without loading other extensions, run this from the package directory:

```bash
pi --no-extensions -e ./index.ts --no-session -p '/adaptive-reasoning status'
```

## License

MIT
