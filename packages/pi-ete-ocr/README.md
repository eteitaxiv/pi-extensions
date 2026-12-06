# pi-ete-ocr

Text extraction and OCR extension for [pi](https://pi.dev) with two backends and automatic quality routing.

**Apache Tika** (your own local container) handles digital documents — PDFs with a text layer, DOCX, XLSX, HTML, EML, RTF, ODT, EPUB — fast and free. **Mistral OCR** (`mistral-ocr-4-1` on api.mistral.ai) handles the hard stuff: scans, photos, faxes, bad-quality PDFs, and any document where offline Tesseract mangles the text (non-English scripts in particular). The `ocr` tool runs Tika first and escalates to Mistral only when the file actually needs it, so simple documents never leave your machine.

## Why

Offline OCR (Tika's bundled Tesseract) is English-centric. A scanned Turkish contract comes back as `TEDARIK SOZLESMESi` — diacritics gone, lines garbled. The same page through Mistral OCR returns clean markdown with layout, headings, and tables:

```
# TEDARİK SÖZLEŞMESİ

## 1. TARAFLAR

a) PERAKENDECİ
Adres : Atatürk Mah. Turgut Özal Bulvarı No:7 Ataşehir / İSTANBUL
```

But you don't want to ship every digital PDF to a cloud API either. pi-ete-ocr routes between them automatically.

## Tools

| Tool | Purpose |
| --- | --- |
| `ocr` | Extract text from a local file. Backends: `auto` (default), `tika`, `mistral`. Mistral-only options: `pages` (array or range string like `"0-5"`), `extract_header`/`extract_footer`, `confidence_granularity` (page/word/block), `table_format` (markdown/html), `annotation_prompt` + `annotation_schema` (structured JSON extraction), `include_image_base64` (saves embedded images to disk); plus `save_to` / `max_chars` for output control. |
| `ocr_config` | Inspect or update settings: Mistral API key, model, Tika URL, output cap. Pings Tika to verify reachability. |
| `/ocr <path>` | Slash command that steers the agent to run the tool. |

## How auto routing works

The `ocr` tool (backend `auto`) runs Tika first, then inspects the result:

| Signal | Decision |
| --- | --- |
| File is a raster image (PNG/JPG/TIFF/WEBP/BMP/GIF) | **Mistral** — pixel content, no text layer to extract |
| PDF metadata `pdf:chars-per-page == 0` (no embedded text layer) | **Mistral** — it's a scan; Tika's Tesseract output is by definition low quality |
| Tika text empty or < 50 chars | **Mistral** — likely a scan or image-only PDF |
| Mojibake / encoding damage in Tika output | **Mistral** |
| > 8 % suspicious words (garbage heuristic) | **Mistral** |
| Anything else (digital PDF, DOCX, XLSX, HTML, EML, …) | **Tika** — clean local extraction |

Fallbacks: if no Mistral key is configured or the API call fails, the tool returns Tika output with a warning instead of failing. Force either backend with `backend: "tika"` or `backend: "mistral"` when you know better than the router. Formats Mistral cannot ingest (DOCX, XLSX, HTML, …) always stay on Tika.

Output is capped (default 24,000 characters); when truncated, the full text is written to `~/.pi/tmp/ocr/` and the path is reported. Pass `save_to` to control the destination.

## Decision guide

Use backend `auto` for normal work and force a backend when you already know the document's needs:

- **Digital document, need full text?** `ocr` with backend `auto` (default) — Tika extracts it locally, free and fast.
- **Scan, photo, or bad-quality document?** `ocr` with backend `auto` — it routes to Mistral and returns clean markdown.
- **Digital document whose text looks garbled?** Some PDFs carry a low-quality embedded OCR layer that parsers return as "success". Re-run with `ocr` backend `mistral`.
- **Huge scanned PDF, few pages matter?** `ocr` with `pages: [0, 5, 9]` (0-indexed, Mistral only).

A companion skill ships with the package and teaches the agent this decision workflow.

## Install

```sh
pi install npm:pi-ete-ocr
```

Or add it to `settings.json`:

```json
{
  "packages": ["npm:pi-ete-ocr"]
}
```

## Setup

**1. Mistral API key** (required for scans; get one at [console.mistral.ai](https://console.mistral.ai)):

Ask the agent to run the `ocr_config` tool:

```json
{ "action": "set", "mistral_api_key": "…" }
```

Keys are stored in `~/.pi/ocr-config.json` with `0600` permissions. Set `PI_OCR_CONFIG` to use an isolated configuration path. With a custom Pi agent directory, the default file is beside that directory's `settings.json`. The `MISTRAL_API_KEY` environment variable overrides the stored key. Default model is `mistral-ocr-4-1` (configurable via `mistral_model`).

**2. Tika server** (optional but recommended; local text extraction):

```sh
mkdir tessdata
docker run --rm -v "$(pwd)/tessdata:/out" --entrypoint sh apache/tika:latest-full \
  -c 'cp -r /usr/share/tesseract-ocr/5/tessdata/. /out/'
curl -sL -o tessdata/tur.traineddata \
  https://github.com/tesseract-ocr/tessdata_best/raw/main/tur.traineddata
```

The full image ships only eng/fra/deu/ita/spa/jpn — drop extra `traineddata` files into that directory. Tika 4 also ignores the old `X-Tika-OCRLanguage` request header, so set the OCR language server-wide via a JSON config (`tika-config.json`):

```json
{
  "server": {
    "host": "0.0.0.0",
    "port": 9998,
    "allowPipes": true,
    "endpoints": ["tika", "rmeta", "meta", "detect", "unpack", "status", "version"]
  },
  "parsers": [
    { "tesseract-ocr-parser": { "language": "tur+eng", "timeoutMillis": 180000 } },
    { "default-parser": {} }
  ]
}
```

The `server` section is mandatory once you pass `-c`, and the timeout field is `timeoutMillis` (some docs wrongly say `timeoutSeconds`, which crashes the parser). Mind the `endpoints` whitelist: it replaces the default set, so forgetting `"version"` there silently disables `/version` (which `ocr_config` uses for its health check). Then run it:

```yaml
services:
  tika:
    image: apache/tika:latest-full
    ports:
      - 127.0.0.1:9998:9998
    volumes:
      - ./tessdata:/usr/share/tesseract-ocr/5/tessdata
      - ./tika-config.json:/tika-config.json
    command: -c /tika-config.json
    restart: unless-stopped
```

Default URL is `http://127.0.0.1:9998`; change it with `ocr_config` (`tika_url`). Without Tika, everything routes to Mistral. Even with language packs installed, local Tesseract remains noticeably worse than Mistral on low-quality scans — that is exactly what the router is for.

Verify both with `ocr_config` action `status`.

## Limits

- Mistral: PDFs ≤ 50 MB / 1000 pages, images ≤ 10 MB. The tool checks before uploading.
- Tika: whatever your container can chew through; 120 s request timeout.
- Only PDFs and raster images go to Mistral; all other formats require Tika.
- Mistral rejects `document_annotation_format` with `json_object` — a full `json_schema` is required (the tool enforces this: `annotation_prompt` and `annotation_schema` must be supplied together).
- With `table_format: "html"`, Mistral pulls tables out of the markdown into a `tables` array with a reference link in the text; the tool inlines the HTML at the reference spot.

## Privacy

Documents routed to Tika never leave your machine. Files routed to Mistral are uploaded (base64) to `api.mistral.ai` for OCR — the router is designed to keep that set as small as possible: only scans, images, and documents whose local extraction failed or looks garbled.

## Tests

```sh
npm test
npm run test:fixtures
npm run test:live
```

The default suite is offline and uses synthetic temporary files. The fixture generator requires Chromium, FFmpeg, Python, and Poppler; the opt-in live suite additionally requires a reachable Tika server and a Mistral key, and uploads the synthetic fixtures to both backends. It never forms part of the default test command.

## License

MIT
