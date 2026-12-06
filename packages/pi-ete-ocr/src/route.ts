/**
 * Auto-routing heuristics: decide which backend handles a file.
 *
 * Routing philosophy: simple things stay local on Tika; only what
 * Tika cannot do well goes to Mistral.
 *
 *   - Raster images are pixel content -> Mistral.
 *   - PDFs without an embedded text layer are scans; Tika's Tesseract
 *     mangles them (English-only, no diacritics) -> Mistral.
 *   - Empty or garbled Tika output -> Mistral.
 *   - Everything else (digital PDFs, DOCX, XLSX, HTML, ...) -> Tika.
 */

import { isImage, mistralSupported } from "./mime.ts";

export type Backend = "tika" | "mistral";

export interface RoutingDecision {
  backend: Backend;
  reason: string;
}

const VOWELS = new Set("aeıioöuüAEIİOÖUÜâîûéèáà");

/** Fraction of words that look like OCR garbage. */
export function garbageRatio(text: string): number {
  const words = text.match(/[A-Za-zÇĞİÖŞÜçğıöşüâÎû0-9']+/g) ?? [];
  if (words.length < 20) return 0;
  let weird = 0;
  for (const w of words) {
    if (/\d/.test(w)) continue;
    if (w.length <= 2) continue;
    const letters = [...w].filter((c) => /[A-Za-zÇĞİÖŞÜçğıöşüâîû]/.test(c));
    if (letters.length === 0) continue;
    const hasVowel = letters.some((c) => VOWELS.has(c));
    if (!hasVowel || w.length > 14) weird++;
  }
  return weird / words.length;
}

/** Obvious mojibake / replacement-character markers. */
export function looksMojibake(text: string): boolean {
  // UTF-8 read as Latin-1: Ã/Â followed by a continuation byte range,
  // or the Unicode replacement character.
  return (
    text.includes("\uFFFD") ||
    /\u00c3[\u0080-\u00bf]/.test(text) ||
    /\u00c2[\u0080-\u00bf]/.test(text) ||
    /\u00c4[\u00b0-\u00b1]/.test(text)
  );
}

/**
 * Decide the backend after Tika has been tried (auto mode).
 * `tikaText`/`tikaMeta` may be null when Tika itself failed.
 */
export function decideBackend(args: {
  mime: string;
  tikaText: string | null;
  tikaMeta: Record<string, unknown> | null;
  tikaFailed: boolean;
}): RoutingDecision {
  const { mime, tikaText, tikaMeta, tikaFailed } = args;

  // Images are pure pixel content: Tika cannot extract embedded text from
  // them, so they always belong to Mistral.
  if (isImage(mime)) {
    return { backend: "mistral", reason: "raster image — OCR required" };
  }

  // Mistral only ingests PDFs and images; other formats must stay on Tika.
  if (!mistralSupported(mime)) {
    if (tikaFailed) {
      return { backend: "tika", reason: `format ${mime} not supported by Mistral; Tika failed — see error` };
    }
    return { backend: "tika", reason: `digital format (${mime}) — Tika handles it locally` };
  }

  // PDF territory from here on.
  if (tikaFailed) {
    return { backend: "mistral", reason: "Tika unavailable/failed — falling back to Mistral" };
  }

  const text = tikaText ?? "";
  const trimmed = text.trim();

  if (trimmed.length === 0) {
    return { backend: "mistral", reason: "Tika extracted no text — likely a scan or image-only PDF" };
  }

  // pdf:chars-per-page is "0" for single-page PDFs and an array like
  // ["0","0"] for multi-page ones. All-zero means PDFBox saw no text
  // layer on any page: whatever text Tika returned was OCR'd by its
  // (English-default) Tesseract — a scan, Mistral territory.
  const charsPerPage = tikaMeta?.["pdf:chars-per-page"];
  if (charsPerPage !== undefined) {
    const values = Array.isArray(charsPerPage) ? charsPerPage : [charsPerPage];
    const parsed = values.map((v) => Number(String(v)));
    if (parsed.length > 0 && parsed.every((n) => n === 0)) {
      return {
        backend: "mistral",
        reason: "PDF has no embedded text layer (scan) — Tika's Tesseract output is low quality",
      };
    }
  }

  if (trimmed.length < 50) {
    return { backend: "mistral", reason: "Tika text nearly empty (<50 chars) — likely a scan" };
  }

  if (looksMojibake(text)) {
    return { backend: "mistral", reason: "Tika output shows encoding damage (mojibake)" };
  }

  const ratio = garbageRatio(text);
  if (ratio > 0.08) {
    return {
      backend: "mistral",
      reason: `Tika output looks garbled (${Math.round(ratio * 100)}% suspicious words)`,
    };
  }

  return {
    backend: "tika",
    reason:
      charsPerPage !== undefined
        ? "PDF has an embedded text layer — Tika extracted it locally"
        : "Tika extracted clean text locally",
  };
}
