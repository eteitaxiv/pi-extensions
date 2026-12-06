# Pi extensions

General-purpose extensions for [Pi](https://pi.dev), published as independent packages from this repository. Each package has its own version, changelog, documentation, tests, and npm release; installing one does not install the others.

## Packages

| Package | Purpose | Install |
| --- | --- | --- |
| [`pi-adaptive-reasoning`](packages/pi-adaptive-reasoning) | Chooses Pi's thinking level per user prompt with a configurable decision model | `pi install npm:pi-adaptive-reasoning` |

Packages are staged here before publication. An install command becomes valid only after that package's npm release.

## Development

```bash
npm test
npm run check
npm run smoke:adaptive-reasoning
```

The smoke test installs into a temporary Pi agent directory and never touches the developer's normal `~/.pi/agent` configuration. See [the publishing guide](docs/publishing.md) for the release process and package conventions.

## License

MIT
