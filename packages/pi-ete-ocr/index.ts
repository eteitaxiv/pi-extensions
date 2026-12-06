/**
 * pi OCR Extension
 *
 * Text extraction + OCR with two backends and automatic routing:
 *
 *   1. Apache Tika (local container, e.g. http://127.0.0.1:9998) — fast, free,
 *      handles digital documents (PDFs with a real text layer, DOCX, XLSX,
 *      HTML, TXT, EML...). Its bundled Tesseract only does basic OCR and
 *      mangles non-English text.
 *   2. Mistral OCR (api.mistral.ai, model mistral-ocr-4-1) — high-quality
 *      cloud OCR for scans, photos and image files. Returns markdown with
 *      layout, tables, blocks and dimensions.
 *
 * Routing (auto mode):
 *   - image files                  -> Mistral (pixel content, Tika can't read it)
 *   - no/empty text layer (scans)  -> Mistral
 *   - empty or garbled Tika output -> Mistral
 *   - otherwise                    -> Tika
 *
 * Tools:
 *   - ocr        : extract text/markdown from a local file
 *   - ocr_config : inspect or update settings (API key, model, Tika URL)
 *
 * Command:
 *   - /ocr <path> : quick extraction via the agent
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import { loadConfig } from "./src/config.ts";
import { OcrTool } from "./src/tools/ocr.ts";
import { OcrConfigTool } from "./src/tools/ocr-config.ts";

export default function (pi: ExtensionAPI) {
  loadConfig();

  pi.registerTool(OcrTool);
  pi.registerTool(OcrConfigTool);

  pi.registerCommand("ocr", {
    description: "OCR a local file (auto-routes between Tika and Mistral)",
    handler: async (args, ctx) => {
      if (!args.trim()) {
        ctx.ui.notify("Usage: /ocr <path-to-file>", "error");
        return;
      }
      pi.sendUserMessage(
        `Use the ocr tool on "${args.trim()}" with default settings and show me the extracted text.`,
        { deliverAs: "steer" },
      );
    },
  });
}
