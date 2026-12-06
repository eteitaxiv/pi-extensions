/**
 * ocr tool — extract text from a local file via Tika or Mistral OCR.
 */

import { Type } from "typebox";
import { mkdirSync, writeFileSync, existsSync, statSync } from "node:fs";
import { isAbsolute, join, dirname, basename } from "node:path";
import { homedir } from "node:os";

import { getConfig, mistralApiKey } from "../config.ts";
import { sniffMime, isImage, mistralSupported } from "../mime.ts";
import { tikaExtract } from "../tika.ts";
import { mistralOcr, MistralError, type MistralPage, type MistralOptions } from "../mistral.ts";
import { decideBackend, garbageRatio, type Backend } from "../route.ts";

type Params = {
  path: string;
  backend?: "auto" | "tika" | "mistral";
  pages?: number[] | string;
  extract_header?: boolean;
  extract_footer?: boolean;
  confidence_granularity?: "page" | "word" | "block";
  table_format?: "markdown" | "html";
  annotation_prompt?: string;
  annotation_schema?: unknown;
  include_image_base64?: boolean;
  save_to?: string;
  max_chars?: number;
};

const FULL_TEXT_DIR = join(homedir(), ".pi", "tmp", "ocr");

function resolvePath(p: string): string {
  const expanded = p.startsWith("~") ? join(homedir(), p.slice(1)) : p;
  return isAbsolute(expanded) ? expanded : join(process.cwd(), expanded);
}

// ---------- Mistral-only option plumbing ----------

/** Build the client options from tool params (Mistral-only fields). */
function mistralOpts(params: Params): MistralOptions {
  let annotationSchema: { name: string; schema: Record<string, unknown> } | undefined;
  if (params.annotation_schema && typeof params.annotation_schema === "object") {
    const obj = params.annotation_schema as Record<string, unknown>;
    if (typeof obj.name === "string" && obj.schema && typeof obj.schema === "object") {
      annotationSchema = { name: obj.name, schema: obj.schema as Record<string, unknown> };
    } else {
      // bare JSON schema — use a default name
      annotationSchema = { name: "annotation", schema: obj };
    }
  }
  return {
    pages: params.pages,
    includeImageBase64: params.include_image_base64,
    extractHeader: params.extract_header,
    extractFooter: params.extract_footer,
    confidenceGranularity: params.confidence_granularity,
    tableFormat: params.table_format,
    annotationPrompt: params.annotation_prompt,
    annotationSchema,
  };
}

/** True when any Mistral-only parameter was supplied (used to warn on Tika results). */
function mistralOnlyRequested(params: Params): boolean {
  return Boolean(
    params.pages !== undefined ||
      params.extract_header ||
      params.extract_footer ||
      params.confidence_granularity ||
      params.table_format ||
      params.annotation_prompt ||
      params.annotation_schema ||
      params.include_image_base64,
  );
}

/** Condense a confidence_scores object into a small summary for details. */
function confidenceSummary(cs: unknown): Record<string, unknown> | undefined {
  if (!cs || typeof cs !== "object") return undefined;
  const obj = cs as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  if (typeof obj.average_page_confidence_score === "number") {
    out.average = Number(obj.average_page_confidence_score.toFixed(3));
  }
  if (typeof obj.minimum_page_confidence_score === "number") {
    out.minimum = Number(obj.minimum_page_confidence_score.toFixed(3));
  }
  for (const key of ["word_confidence_scores", "block_confidence_scores"]) {
    const arr = obj[key];
    if (Array.isArray(arr) && arr.length > 0 && arr.every((n) => typeof n === "number")) {
      const nums = arr as number[];
      out.count = nums.length;
      out.average = Number((nums.reduce((a, b) => a + b, 0) / nums.length).toFixed(3));
      out.minimum = Number(Math.min(...nums).toFixed(3));
      break;
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** Save base64 images returned by Mistral to disk; returns paths (undefined when none). */
function saveMistralImages(sourceFile: string, pages: MistralPage[]): string[] | undefined {
  const entries: Array<{ id: string; b64: string; page: number }> = [];
  for (const p of pages) {
    for (const im of (p.images ?? []) as Array<Record<string, unknown>>) {
      const id = typeof im.id === "string" ? im.id : "image.png";
      let b64 = typeof im.image_base64 === "string" ? im.image_base64 : null;
      if (b64?.startsWith("data:")) b64 = b64.slice(b64.indexOf(",") + 1);
      if (b64) entries.push({ id, b64, page: p.index });
    }
  }
  if (entries.length === 0) return undefined;
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const dir = join(FULL_TEXT_DIR, `${basename(sourceFile)}-${stamp}-images`);
  mkdirSync(dir, { recursive: true });
  const paths: string[] = [];
  for (const e of entries) {
    const safe = e.id.replace(/[^A-Za-z0-9._-]/g, "_");
    const out = join(dir, `p${e.page + 1}-${safe}`);
    writeFileSync(out, Buffer.from(e.b64, "base64"));
    paths.push(out);
  }
  return paths;
}

function renderMistral(pages: MistralPage[]): string {
  return pages
    .map((p) => {
      let body = (p.markdown ?? "").trim();
      // With table_format "html" (and for complex tables), Mistral pulls tables
      // out of the markdown and leaves a reference link like [tbl-0.html](tbl-0.html);
      // inline the actual table content at that spot.
      for (const t of (p.tables ?? []) as Array<{ id?: string; content?: string }>) {
        if (t.id && typeof t.content === "string") {
          const ref = `[${t.id}](${t.id})`;
          body = body.includes(ref) ? body.replace(ref, t.content) : `${body}\n\n${t.content}`;
        }
      }
      if (p.header) body = `[header] ${p.header.trim()}\n\n${body}`;
      if (p.footer) body = `${body}\n\n[footer] ${p.footer.trim()}`;
      return pages.length > 1 ? `\n\n## ---- Page ${p.index + 1} ----\n\n${body}` : body;
    })
    .join("\n");
}

function renderAnnotation(annotation: unknown): string | null {
  if (!annotation) return null;
  const raw = typeof annotation === "string" ? annotation : JSON.stringify(annotation);
  return `## Document annotation\n\n\`\`\`json\n${raw}\n\`\`\``;
}

// ---------- tool ----------

function headerBlock(args: {
  file: string;
  mime: string;
  backend: string;
  reason: string;
  pageCount: number;
  totalChars: number;
  savedTo?: string;
  savedImages?: string[];
  warning?: string;
}): string {
  const lines = [
    `[ocr] ${args.file} (${args.mime})`,
    `backend: ${args.backend} — ${args.reason}`,
    `pages: ${args.pageCount} | extracted chars: ${args.totalChars.toLocaleString("en-US")}`,
  ];
  if (args.savedImages) {
    lines.push(`extracted images (${args.savedImages.length}) saved to: ${dirname(args.savedImages[0])}`);
  }
  if (args.warning) lines.push(`warning: ${args.warning}`);
  if (args.savedTo) lines.push(`full text saved to: ${args.savedTo}`);
  return lines.join("\n") + "\n";
}

export const OcrTool = {
  name: "ocr",
  label: "OCR / Text Extraction",
  description:
    "Extract text from a local document or image. Two backends with automatic routing: Apache Tika (local, fast, free) for digital documents with a text layer (PDF, DOCX, XLSX, HTML, EML...), and Mistral OCR (cloud, model mistral-ocr-4-1) for scans, photos and image files, returning clean markdown with layout. Auto mode runs Tika first and escalates to Mistral when the file is a scan, has no text layer, or Tika's output is empty/garbled. Mistral-only extras: page selection (array or range string), header/footer extraction, confidence scores, table format, structured document annotation (JSON schema), and embedded-image extraction. Use backend:'mistral' to force high-quality OCR, backend:'tika' to stay local.",
  parameters: Type.Object({
    path: Type.String({
      description:
        "Path to the file (absolute, or relative to the working directory; ~ is expanded). PDF, PNG, JPG, TIFF, WEBP, DOCX, XLSX, HTML, TXT, EML, etc.",
    }),
    backend: Type.Optional(
      Type.Union(
        [
          Type.Literal("auto", { description: "Route automatically (default)" }),
          Type.Literal("tika", { description: "Force local Tika" }),
          Type.Literal("mistral", { description: "Force Mistral OCR (scans/images only)" }),
        ],
        { description: "Backend selection. Default: auto." },
      ),
    ),
    pages: Type.Optional(
      Type.Union(
        [
          Type.Array(Type.Number(), { description: "0-indexed page numbers, e.g. [0,2,5]" }),
          Type.String({ description: "range string, e.g. '0-5' or '0,2-4'" }),
        ],
        {
          description:
            "Mistral only: process just these pages (0-indexed), e.g. [0,2,5] or '2-5'. Cheaper for large PDFs. Ignored by Tika.",
        },
      ),
    ),
    extract_header: Type.Optional(
      Type.Boolean({
        description:
          "Mistral only: extract the page header into the header field and remove it from the markdown.",
      }),
    ),
    extract_footer: Type.Optional(
      Type.Boolean({
        description:
          "Mistral only: extract the page footer into the footer field and remove it from the markdown.",
      }),
    ),
    confidence_granularity: Type.Optional(
      Type.Union(
        [
          Type.Literal("page", { description: "one aggregate score per page (small)" }),
          Type.Literal("word", { description: "per-word scores (summarized in details)" }),
          Type.Literal("block", { description: "per-block scores (summarized in details)" }),
        ],
        { description: "Mistral only: request OCR confidence scores at this granularity." },
      ),
    ),
    table_format: Type.Optional(
      Type.Union(
        [
          Type.Literal("markdown", { description: "markdown tables (default)" }),
          Type.Literal("html", { description: "HTML tables" }),
        ],
        { description: "Mistral only: output format for tables." },
      ),
    ),
    annotation_prompt: Type.Optional(
      Type.String({
        description:
          "Mistral only: prompt guiding structured extraction over the whole document (e.g. 'List all parties, dates, and governing law'). Requires annotation_schema. The result is returned as JSON in document_annotation.",
      }),
    ),
    annotation_schema: Type.Optional(
      Type.Any({
        description:
          "Mistral only: JSON schema for the annotation output. Either the bare schema (default name 'annotation') or {name, schema}. Required together with annotation_prompt — Mistral rejects json_object mode.",
      }),
    ),
    include_image_base64: Type.Optional(
      Type.Boolean({
        description:
          "Mistral only: return embedded images. They are saved to ~/.pi/tmp/ocr/<file>-<stamp>-images/ and the paths are reported.",
      }),
    ),
    save_to: Type.Optional(
      Type.String({
        description:
          "Optional path to write the full extracted text/markdown to (useful when output exceeds max_chars).",
      }),
    ),
    max_chars: Type.Optional(
      Type.Number({
        description:
          "Max characters of text returned in the tool result. Default from config (24000). Full text is saved to a file when truncated.",
      }),
    ),
  }),

  async execute(_toolCallId: string, params: Params, signal: AbortSignal) {
    const cfg = getConfig();
    const filePath = resolvePath(params.path);
    if (!existsSync(filePath)) {
      throw new Error(`File not found: ${filePath}`);
    }
    const { mime } = sniffMime(filePath);
    const backend: "auto" | "tika" | "mistral" = params.backend ?? "auto";
    const maxChars = params.max_chars ?? cfg.maxOutputChars;
    const mistralOnly = mistralOnlyRequested(params);

    if (params.annotation_prompt && !params.annotation_schema) {
      throw new Error(
        "annotation_prompt requires annotation_schema — Mistral rejects json_object mode, a full JSON schema is required.",
      );
    }
    if (params.annotation_schema && !params.annotation_prompt) {
      throw new Error("annotation_schema requires annotation_prompt — supply both or neither.");
    }

    /** Run Mistral and build the tool result (shared by all Mistral paths). */
    const runMistral = async (reason: string) => {
      const key = mistralApiKey();
      if (!key) {
        throw new Error("No Mistral API key configured. Use the ocr_config tool to set one.");
      }
      const resp = await mistralOcr(
        key,
        cfg.mistralModel,
        filePath,
        mime,
        mistralOpts(params),
        signal,
      );
      const annotation = renderAnnotation(resp.document_annotation);
      const text = (annotation ? `${annotation}\n\n` : "") + renderMistral(resp.pages);
      const savedImages = params.include_image_base64
        ? saveMistralImages(filePath, resp.pages)
        : undefined;
      return finish({
        file: filePath,
        mime,
        backend: "mistral",
        reason,
        text,
        pages: resp.pages.map((p) => ({
          index: p.index,
          chars: (p.markdown ?? "").length,
          dimensions: p.dimensions,
          confidence: confidenceSummary(p.confidence_scores),
          header: p.header ?? undefined,
          footer: p.footer ?? undefined,
        })),
        usage: resp.usage_info,
        maxChars,
        saveTo: params.save_to,
        annotation: resp.document_annotation ?? undefined,
        savedImages,
      });
    };

    // ---------- forced mistral ----------
    if (backend === "mistral") {
      if (!mistralSupported(mime)) {
        throw new Error(
          `Mistral OCR only supports PDFs and raster images, not ${mime}. Use backend 'tika' for this file.`,
        );
      }
      return runMistral("forced by caller");
    }

    // ---------- forced tika ----------
    if (backend === "tika") {
      const { text, meta } = await tikaExtract(cfg.tikaUrl, filePath, mime, signal);
      return finish({
        file: filePath,
        mime,
        backend: "tika",
        reason: "forced by caller",
        text,
        pages: [{ index: 0, chars: text.length }],
        meta,
        maxChars,
        saveTo: params.save_to,
        warning: mistralOnly
          ? "Mistral-only parameters (pages, extract_header/footer, confidence, table_format, annotation, include_image_base64) were ignored — backend is Tika"
          : undefined,
      });
    }

    // ---------- auto ----------
    // Images skip Tika entirely: no text layer to find, Tesseract would
    // only produce a worse version of what Mistral does.
    if (isImage(mime)) {
      const key = mistralApiKey();
      if (!key) {
        throw new Error(
          "Raster image needs Mistral OCR but no API key is configured. Use the ocr_config tool to set one.",
        );
      }
      return runMistral("raster image — OCR required");
    }

    // Digital-first: try Tika, then decide whether to escalate.
    let tikaText: string | null = null;
    let tikaMeta: Record<string, unknown> | null = null;
    let tikaFailed = false;
    try {
      const r = await tikaExtract(cfg.tikaUrl, filePath, mime, signal);
      tikaText = r.text;
      tikaMeta = r.meta;
    } catch (err) {
      tikaFailed = true;
      if (!mistralSupported(mime)) throw err; // nowhere else to go
    }

    const decision = decideBackend({ mime, tikaText, tikaMeta, tikaFailed });

    if (decision.backend === "tika") {
      return finish({
        file: filePath,
        mime,
        backend: "tika",
        reason: decision.reason,
        text: tikaText ?? "",
        pages: [{ index: 0, chars: (tikaText ?? "").length }],
        meta: tikaMeta ?? undefined,
        maxChars,
        saveTo: params.save_to,
        warning: mistralOnly
          ? "Mistral-only parameters (pages, extract_header/footer, confidence, table_format, annotation, include_image_base64) were ignored — routed to Tika (digital document)"
          : undefined,
      });
    }

    // Escalate to Mistral; fall back to Tika text if Mistral is unusable.
    const key = mistralApiKey();
    if (!key) {
      if (tikaText && tikaText.trim().length > 0) {
        return finish({
          file: filePath,
          mime,
          backend: "tika",
          reason: decision.reason,
          text: tikaText,
          pages: [{ index: 0, chars: tikaText.length }],
          meta: tikaMeta ?? undefined,
          maxChars,
          saveTo: params.save_to,
          warning:
            "Auto-routing wanted Mistral (scan/garbled text) but no API key is configured — returning Tika output instead. Set a key with ocr_config.",
        });
      }
      throw new Error(
        "No Mistral API key configured and Tika produced no usable text. Use the ocr_config tool to set a key.",
      );
    }

    try {
      return await runMistral(decision.reason);
    } catch (err) {
      if (tikaText && tikaText.trim().length > 0 && !(err instanceof MistralError && err.status === 401)) {
        return finish({
          file: filePath,
          mime,
          backend: "tika",
          reason: `${decision.reason}; Mistral failed (${err instanceof Error ? err.message : String(err)}) — fell back to Tika output`,
          text: tikaText,
          pages: [{ index: 0, chars: tikaText.length }],
          meta: tikaMeta ?? undefined,
          maxChars,
          saveTo: params.save_to,
        });
      }
      throw err;
    }
  },
};

// ---------- shared result builder ----------

interface FinishArgs {
  file: string;
  mime: string;
  backend: Backend;
  reason: string;
  text: string;
  pages: Array<{
    index: number;
    chars: number;
    dimensions?: unknown;
    confidence?: unknown;
    header?: string;
    footer?: string;
  }>;
  meta?: Record<string, unknown>;
  usage?: { pages_processed?: number; doc_size_bytes?: number };
  maxChars: number;
  saveTo?: string;
  warning?: string;
  annotation?: unknown;
  savedImages?: string[];
}

function finish(args: FinishArgs) {
  const totalChars = args.text.length;
  let savedTo: string | undefined;

  if (args.saveTo) {
    const out = resolvePath(args.saveTo);
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, args.text);
    savedTo = out;
  } else if (totalChars > args.maxChars) {
    mkdirSync(FULL_TEXT_DIR, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const out = join(FULL_TEXT_DIR, `${basename(args.file)}-${stamp}.txt`);
    writeFileSync(out, args.text);
    savedTo = out;
  }

  const truncated = totalChars > args.maxChars && !args.saveTo;
  let body = args.text;
  if (truncated) {
    body = args.text.slice(0, args.maxChars);
    // try to cut at a whitespace boundary for readability
    const cut = body.lastIndexOf("\n");
    if (cut > args.maxChars * 0.9) body = body.slice(0, cut);
    body += `\n\n[... truncated at ${body.length.toLocaleString("en-US")} of ${totalChars.toLocaleString("en-US")} chars — full text saved to ${savedTo}]`;
  }

  const content = headerBlock({
    file: args.file,
    mime: args.mime,
    backend: args.backend,
    reason: args.reason,
    pageCount: args.pages.length,
    totalChars,
    savedTo,
    savedImages: args.savedImages,
    warning: args.warning,
  }) + (body.trim() ? "\n" + body : "\n(no text extracted)");

  const details: Record<string, unknown> = {
    backend: args.backend,
    routing: args.reason,
    file: args.file,
    mime: args.mime,
    sizeBytes: statSync(args.file).size,
    pages: args.pages,
    totalChars,
    truncated,
    savedTo,
  };
  if (args.annotation !== undefined) details.annotation = args.annotation;
  if (args.savedImages) details.images = args.savedImages;
  if (args.usage) details.mistralUsage = args.usage;
  if (args.meta) {
    details.tika = {
      contentType: args.meta["Content-Type"] ?? args.meta["dc:format"],
      charsPerPage: args.meta["pdf:chars-per-page"],
      garbageRatio: Number(garbageRatio(args.text).toFixed(3)),
    };
  }
  if (args.warning) details.warning = args.warning;

  return { content: [{ type: "text" as const, text: content }], details };
}
