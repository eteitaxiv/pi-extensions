/**
 * ocr_config tool — inspect or update pi-ocr settings.
 */

import { Type } from "typebox";

import { configPath, getConfig, mistralApiKey, updateConfig, type OcrConfig } from "../config.ts";
import { tikaPing } from "../tika.ts";

type Params = {
  action?: "status" | "set";
  mistral_api_key?: string;
  mistral_model?: string;
  tika_url?: string;
  max_output_chars?: number;
};

export const OcrConfigTool = {
  name: "ocr_config",
  label: "OCR Configuration",
  description:
    "Inspect or update pi-ocr settings: Mistral API key, OCR model (default mistral-ocr-4-1), Tika server URL (default http://127.0.0.1:9998), and the max chars returned per ocr call. Run with action 'status' to check the Tika connection and key presence. Stored in ~/.pi/ocr-config.json (chmod 600). The MISTRAL_API_KEY environment variable overrides the stored key.",
  parameters: Type.Object({
    action: Type.Optional(
      Type.Union(
        [
          Type.Literal("status", { description: "Show current settings and ping Tika (default)" }),
          Type.Literal("set", { description: "Update provided fields" }),
        ],
        { description: "What to do. Default: status." },
      ),
    ),
    mistral_api_key: Type.Optional(
      Type.String({ description: "Mistral API key to store (only with action 'set')." }),
    ),
    mistral_model: Type.Optional(
      Type.String({ description: "Mistral OCR model id, e.g. mistral-ocr-4-1 (only with action 'set')." }),
    ),
    tika_url: Type.Optional(
      Type.String({ description: "Tika server base URL (only with action 'set')." }),
    ),
    max_output_chars: Type.Optional(
      Type.Number({ description: "Max characters of text returned per ocr call (only with action 'set')." }),
    ),
  }),

  async execute(_toolCallId: string, params: Params, _signal: AbortSignal) {
    if (params.action === "set") {
      const patch: Partial<OcrConfig> = {};
      if (params.mistral_api_key !== undefined) patch.mistralApiKey = params.mistral_api_key;
      if (params.mistral_model !== undefined) patch.mistralModel = params.mistral_model;
      if (params.tika_url !== undefined) patch.tikaUrl = params.tika_url;
      if (params.max_output_chars !== undefined) patch.maxOutputChars = params.max_output_chars;
      if (Object.keys(patch).length === 0) {
        throw new Error("Nothing to set: provide at least one field to update.");
      }
      updateConfig(patch);
    }

    const cfg = getConfig();
    const tikaVersion = await tikaPing(cfg.tikaUrl);
    const hasKey = !!mistralApiKey();

    const lines = [
      `config file: ${configPath()}`,
      `mistral api key: ${hasKey ? "configured" : "MISSING — set with ocr_config action 'set'"}`,
      `mistral model: ${cfg.mistralModel}`,
      `tika server: ${cfg.tikaUrl} — ${tikaVersion ? `reachable (${tikaVersion})` : "UNREACHABLE"}`,
      `max output chars: ${cfg.maxOutputChars}`,
    ];

    return {
      content: [{ type: "text" as const, text: `[ocr_config]\n${lines.join("\n")}` }],
      details: {
        configPath: configPath(),
        mistralKeyConfigured: hasKey,
        mistralModel: cfg.mistralModel,
        tikaUrl: cfg.tikaUrl,
        tikaReachable: !!tikaVersion,
        tikaVersion,
        maxOutputChars: cfg.maxOutputChars,
      },
    };
  },
};
