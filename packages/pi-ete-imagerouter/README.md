# pi-ete-imagerouter

[ImageRouter](https://imagerouter.io) image generation and editing for [Pi](https://pi.dev): one OpenAI-compatible API over a large catalog of image models, with pay-per-image and selected free models. The extension deliberately exposes one configuration command and three focused tools.

## Requirements

- Pi with extension-package support; verified with Pi 1.8.0
- Node.js 22.6 or newer
- An ImageRouter API key for generation and editing; the public model catalog and abilities inspection do not require a key

## Install and configure

```bash
pi install npm:pi-ete-imagerouter
```

Then run:

```text
/imagerouter
/imagerouter key <key>
/imagerouter model <id>
/imagerouter output <directory>
/imagerouter status
```

The interactive wizard guides API-key and model selection. Model arguments tab-complete from the live catalog. Configuration is written with mode `0600` to `~/.pi/imagerouter-config.json` and contains `apiKey`, `model`, `outputDir`, and `outputFormat`. Set `PI_IMAGEROUTER_CONFIG` to use an isolated configuration path. With a custom Pi agent directory, the default file is beside that directory's `settings.json`. The default output directory is `~/Workspace/images`; choose another with `/imagerouter output`.

Reload or restart long-lived Pi hosts after installation. Remove with `pi remove npm:pi-ete-imagerouter`.

## Tools

| Tool | Purpose |
| --- | --- |
| `imagerouter_abilities` | Report the selected model's text/edit/mask/quality support, allowed sizes, and per-image pricing; no paid call |
| `imagerouter_generate` | Generate one image from a prompt with optional size and quality |
| `imagerouter_edit` | Edit or combine 1–16 local images with an optional mask, prompt, size, and quality |

Before every paid request, the extension checks the cached model catalog. A mask on a mask-less model, an unlisted fixed size, or editing through a text-only model is refused before credit is spent. Unsupported soft options are omitted and reported. Catalog retrieval problems do not block a request.

Full-size images are saved as `<timestamp>_<model>_<slug>.<ext>`. The extension sniffs the returned bytes rather than trusting the requested format, and returns a preview of at most 1024 pixels together with path, dimensions, format, cost, and latency. A short system-prompt section instructs the agent to make exactly one image per explicit request and never produce variants or paid retries unless asked.

## Privacy and cost

Prompts and input images are sent to ImageRouter and the selected upstream model provider. Local output paths are returned to the conversation. `:free` models may have daily limits; `test/test` is a free pipeline-test model intended for integration checks. Always inspect `imagerouter_abilities` for current model capabilities and pricing rather than relying on a static README list.

## Tests

```bash
npm test
IMAGEROUTER_TEST_KEY=<key> npm run test:live
```

The default suite uses synthetic images, a temporary home directory, mocked configuration, and a read of the public catalog; it needs no API key and performs no paid generation. The opt-in live suite additionally exercises generation and editing through the free `test/test` model. No real user configuration is read or modified.

## License

MIT
