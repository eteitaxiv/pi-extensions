---
name: ocr
description: >-
  Use whenever text needs to be extracted from a document, scan, photograph,
  or image. The pi-ete-ocr extension provides local Apache Tika extraction,
  Mistral OCR for difficult documents, and automatic quality routing.
license: MIT
compatibility: >-
  Requires the ocr and ocr_config tools from pi-ete-ocr. Tika is recommended
  for local digital documents; a Mistral API key is required for cloud OCR.
metadata:
  author: eteitaxiv
  primary-interface: ocr, ocr_config tools
---

# OCR with Tika and Mistral

Use the `ocr` tool for document extraction. Backend `auto` tries local Tika first and escalates only when the document or extracted text requires Mistral. This keeps ordinary digital documents local, fast, and private.

- **Apache Tika** handles PDFs with a text layer, DOCX, XLSX, CSV, HTML, EML, MSG, RTF, ODT, EPUB, and plain text. Its bundled Tesseract can also provide a local OCR fallback.
- **Mistral OCR** handles scans, photos, faxes, raster images, bad PDFs, mojibake, and garbled embedded OCR layers. It returns Markdown with layout, headings, and tables. Files routed to Mistral leave the machine.

## Decision workflow

1. For any ordinary document, call `ocr` with default settings. Do not force a backend merely because the file is a PDF.
2. For scans, photographs, image files, or visibly bad PDFs, use `auto`; images and textless PDFs route to Mistral automatically.
3. If digital extraction looks garbled or loses diacritics, retry with `backend: "mistral"`. Some PDFs contain a low-quality embedded OCR layer that parsers report as successful text.
4. For a large scan where only some pages matter, pass `pages` as zero-indexed array such as `[0, 5, 9]` or a range such as `"2-5"`. This is Mistral-only and reduces processing.
5. For structured fields, supply both `annotation_prompt` and `annotation_schema`. Ask for the parties, dates, amounts, or other fields needed and provide a full JSON schema. Mistral rejects `json_object` mode; supplying only one of the pair is an error.
6. Use `extract_header` or `extract_footer` to separate repeating page furniture, and `confidence_granularity` when page, word, or block confidence scores are useful.
7. Use `table_format: "html"` when HTML tables are preferable to Markdown. Use `include_image_base64` to save embedded stamps, signatures, and figures; returned paths appear in `details.images`.
8. Use `save_to` for a deliberate full-text destination and `max_chars` to bound conversation output. Truncated full text is otherwise saved under `~/.pi/tmp/ocr/`.

Mistral-only parameters on a Tika-routed document produce an ignored-option warning rather than silent behavior.

## Routing rules

Raster images always go to Mistral. PDFs whose `pdf:chars-per-page` metadata is zero on every page are scans. Empty or nearly empty Tika output, mojibake, and more than 8% suspicious words also escalate. Formats Mistral cannot ingest always stay on Tika. If Mistral is unconfigured or fails, the tool returns available Tika output with a warning; force `backend: "tika"` or `"mistral"` when you know which path is required.

## Configuration and limits

`ocr_config` with `action: "status"` reports the Mistral key presence, model, Tika URL, and reachability. Settings live in `~/.pi/ocr-config.json` with restrictive permissions; `PI_OCR_CONFIG` relocates the file and `MISTRAL_API_KEY` overrides the stored key. The default Tika endpoint is `http://127.0.0.1:9998`.

Mistral limits are 50 MB / 1000 pages for PDFs and 10 MB for images. Cloud OCR can incur cost and significant latency; check current provider terms rather than assuming a plan. Tika 4 ignores the old `X-Tika-OCRLanguage` header, so configure OCR languages server-side. The parser timeout field is `timeoutMillis`, not `timeoutSeconds`.
