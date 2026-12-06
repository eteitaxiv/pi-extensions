# pi-ete-sampler-enforcer

Enforces `temperature` and `top_p` on outgoing [Pi](https://pi.dev) provider requests, including main-agent, compaction, and child-agent requests made by processes that load the extension.

The hook runs after Pi has built the provider-specific payload. It supports OpenAI chat/responses-style bodies and Anthropic message bodies, plus a defensive nested `body` shape used by some SDK embeds. Unknown payload shapes are logged once and left untouched rather than risking a broken request.

## Install

```bash
pi install npm:pi-ete-sampler-enforcer
```

Reload or restart long-lived Pi hosts after installation. Remove with `pi remove npm:pi-ete-sampler-enforcer`.

## Settings

Defaults are `top_p: 0.95` and `temperature: 0.8`:

```text
/sampler
/sampler top-p 0.9
/sampler temp 0.7
/sampler top-p 0.9 temp 0.7
/sampler reset
```

Both values are clamped to the universal 0–1 range. Although some OpenAI models accept temperatures up to 2, Anthropic's 0–1 range is the safe common denominator. These settings override provider defaults and any values already present in the request; they do not add sampling fields to unrecognized APIs.

Configuration is stored with mode `0600` at `~/.pi/agent/sampler-enforcer.json`, or beside `settings.json` in a custom agent directory. Set `PI_SAMPLER_ENFORCER_CONFIG` to override the path for isolated testing.

## Compatibility and limitations

Providers can reject sampling parameters for particular models even when their general API supports them. This extension cannot infer model-specific restrictions from the payload. If a provider rejects a request, disable or reconfigure the extension for that workload. It does not control `top_k`, penalties, seeds, or provider-specific reasoning settings.

## Tests

```bash
npm test
```

The suite covers supported and unknown payload shapes, argument parsing, clamping, defaults, persistence, and restrictive file permissions without making network requests.

## License

MIT
