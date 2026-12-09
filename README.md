# Pi extensions

General-purpose extensions for [Pi](https://pi.dev), published as independent packages from this repository. Each package has its own version, changelog, documentation, tests, and npm release; installing one does not install the others.

All packages use the uniform **`pi-ete-`** namespace so their names remain consistent and do not collide with existing npm packages.

## Packages

| Package | Purpose | Install |
| --- | --- | --- |
| [`pi-ete-adaptive-reasoning`](packages/pi-ete-adaptive-reasoning) | Chooses Pi's thinking level per prompt with a configurable decision model | `pi install npm:pi-ete-adaptive-reasoning` |
| [`pi-ete-specialists`](packages/pi-ete-specialists) | File-driven specialist subagents, with Quill and Anvil examples and lifecycle commands | `pi install npm:pi-ete-specialists` |
| [`pi-ete-ocr`](packages/pi-ete-ocr) | Local Tika extraction and Mistral OCR with automatic quality routing | `pi install npm:pi-ete-ocr` |
| [`pi-ete-knowledge`](packages/pi-ete-knowledge) | Curated tree-first Markdown knowledge with selective reads and atomic edits | `pi install npm:pi-ete-knowledge` |
| [`pi-ete-scheduler`](packages/pi-ete-scheduler) | Scheduled headless Pi agents over systemd user timers | `pi install npm:pi-ete-scheduler` |
| [`pi-ete-web`](packages/pi-ete-web) | Rendered browsing through Kitesurf and cited research through Delphi | `pi install npm:pi-ete-web` |
| [`pi-ete-time-and-weather`](packages/pi-ete-time-and-weather) | On-demand local time and worldwide weather without a volatile prompt clock | `pi install npm:pi-ete-time-and-weather` |
| [`pi-ete-sampler-enforcer`](packages/pi-ete-sampler-enforcer) | Enforces temperature and top-p on supported provider request payloads | `pi install npm:pi-ete-sampler-enforcer` |
| [`pi-ete-mnemosyne`](packages/pi-ete-mnemosyne) | Persistent local-first memory through the Mnemosyne CLI | `pi install npm:pi-ete-mnemosyne` |
| [`pi-ete-imagerouter`](packages/pi-ete-imagerouter) | Image generation and editing with ImageRouter capability preflight checks | `pi install npm:pi-ete-imagerouter` |
| [`pi-ete-variables`](packages/pi-ete-variables) | Static profile and optional clock variables for system-prompt templates | `pi install npm:pi-ete-variables` |
| [`pi-ete-ask`](packages/pi-ete-ask) | Structured questions with a native one-panel questionnaire in Pi Lounge | `pi install npm:pi-ete-ask` |
| [`pi-ete-todo`](packages/pi-ete-todo) | Task list with branch-safe replay and a live composer widget | `pi install npm:pi-ete-todo` |

Packages are staged here before publication. An install command becomes valid only after that package's npm release. npm packages carrying the `pi-package` keyword are eligible for discovery in the [Pi package gallery](https://pi.dev/packages).

## Development

```bash
npm ci
npm test
npm run typecheck
npm run check
npm run pack:check
npm run smoke
```

The test command runs every package's default, non-destructive suite. Live OCR, browser, Delphi, and paid image tests are separate opt-in commands documented in their packages. The hygiene scan rejects personal paths, private endpoints, high-confidence credential patterns, runtime configuration, missing package metadata, and symlinks. Package dry-runs inspect every npm tarball. The smoke suite installs each extension into a temporary Pi agent directory and invokes a harmless status or usage command without touching the developer's normal `~/.pi/agent` configuration.

See [the publishing guide](docs/publishing.md) for package conventions and the release process.

## License

MIT
