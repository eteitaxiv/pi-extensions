/**
 * Mistral OCR client (api.mistral.ai, model mistral-ocr-4-1).
 *
 * Verified schema for mistral-ocr-4-1 (older fields like image_mode,
 * annotation_hint and bounding_box are REJECTED by this model;
 * document_annotation_format with type "json_object" is also rejected —
 * a full json_schema is required):
 *   POST /v1/ocr
 *   { model, document: { type: "document_url"|"image_url",
 *       document_url|image_url: "data:<mime>;base64,..." },
 *     pages?: number[]|string ("0,1,2" / "0-5" / "0,2-4"),
 *     include_image_base64?: boolean, extract_header?: boolean,
 *     extract_footer?: boolean,
 *     confidence_scores_granularity?: "page"|"word"|"block",
 *     table_format?: "markdown"|"html",
 *     document_annotation_prompt?: string,
 *     document_annotation_format?: { type: "json_schema",
 *       json_schema: { name, schema } } }
 *
 * Response pages carry: index, markdown, images, tables, hyperlinks,
 * header, footer, dimensions {dpi,height,width}, confidence_scores, blocks.
 * document_annotation (string, JSON) is present when annotation was requested.
 */

import { readFileSync } from "node:fs";

export interface MistralPage {
  index: number;
  markdown: string;
  images?: unknown[];
  tables?: unknown[];
  hyperlinks?: unknown[];
  header?: string | null;
  footer?: string | null;
  dimensions?: { dpi?: number; height?: number; width?: number };
  confidence_scores?: unknown;
  blocks?: Array<{
    top_left_x?: number;
    top_left_y?: number;
    bottom_right_x?: number;
    bottom_right_y?: number;
    content?: string;
    type?: string;
  }>;
}

export interface MistralOcrResponse {
  model?: string;
  pages: MistralPage[];
  document_annotation?: unknown;
  usage_info?: { pages_processed?: number; doc_size_bytes?: number };
}

export class MistralError extends Error {
  readonly status?: number;

  constructor(message: string, status?: number) {
    super(message);
    this.name = "MistralError";
    this.status = status;
  }
}

const MISTRAL_PDF_LIMIT = 50 * 1024 * 1024; // 50 MB
const MISTRAL_IMAGE_LIMIT = 10 * 1024 * 1024; // 10 MB

export interface MistralOptions {
  pages?: number[] | string;
  includeImageBase64?: boolean;
  extractHeader?: boolean;
  extractFooter?: boolean;
  confidenceGranularity?: "page" | "word" | "block";
  tableFormat?: "markdown" | "html";
  annotationPrompt?: string;
  annotationSchema?: { name: string; schema: Record<string, unknown> };
}

export async function mistralOcr(
  apiKey: string,
  model: string,
  path: string,
  mime: string,
  opts: MistralOptions = {},
  signal?: AbortSignal,
): Promise<MistralOcrResponse> {
  const buf = readFileSync(path);
  const isPdf = mime === "application/pdf";
  const limit = isPdf ? MISTRAL_PDF_LIMIT : MISTRAL_IMAGE_LIMIT;
  if (buf.length > limit) {
    throw new MistralError(
      `File is ${(buf.length / 1024 / 1024).toFixed(1)} MB; Mistral OCR limit is ${limit / 1024 / 1024} MB for ${isPdf ? "PDFs" : "images"}.`,
    );
  }

  const dataUri = `data:${mime};base64,${buf.toString("base64")}`;
  const body: Record<string, unknown> = {
    model,
    document: isPdf
      ? { type: "document_url", document_url: dataUri }
      : { type: "image_url", image_url: dataUri },
  };
  if (opts.pages !== undefined && (typeof opts.pages === "string" ? opts.pages.trim() !== "" : opts.pages.length > 0)) {
    body.pages = opts.pages;
  }
  if (opts.includeImageBase64) body.include_image_base64 = true;
  if (opts.extractHeader) body.extract_header = true;
  if (opts.extractFooter) body.extract_footer = true;
  if (opts.confidenceGranularity) body.confidence_scores_granularity = opts.confidenceGranularity;
  if (opts.tableFormat) body.table_format = opts.tableFormat;
  if (opts.annotationPrompt && opts.annotationSchema) {
    body.document_annotation_prompt = opts.annotationPrompt;
    body.document_annotation_format = {
      type: "json_schema",
      json_schema: {
        name: opts.annotationSchema.name,
        schema: opts.annotationSchema.schema,
      },
    };
  }

  const res = await fetch("https://api.mistral.ai/v1/ocr", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
    signal: signal ?? AbortSignal.timeout(300_000),
  });

  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    let msg = detail.slice(0, 400);
    try {
      const parsed = JSON.parse(detail);
      const d = parsed?.message?.detail ?? parsed?.message;
      if (Array.isArray(d)) {
        msg = d
          .map((e: { loc?: string[]; msg?: string }) => `${(e.loc ?? []).join(".")}: ${e.msg ?? ""}`)
          .join("; ");
      } else if (d) {
        msg = String(d).slice(0, 400);
      }
    } catch {
      /* keep raw text */
    }
    throw new MistralError(`Mistral OCR HTTP ${res.status}: ${msg}`, res.status);
  }

  return (await res.json()) as MistralOcrResponse;
}
