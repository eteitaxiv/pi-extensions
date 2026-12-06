/**
 * MIME sniffing by magic bytes + extension fallback.
 */

import { readFileSync } from "node:fs";

const EXT_MIME: Record<string, string> = {
  pdf: "application/pdf",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  tif: "image/tiff",
  tiff: "image/tiff",
  bmp: "image/bmp",
  gif: "image/gif",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  doc: "application/msword",
  xls: "application/vnd.ms-excel",
  ppt: "application/vnd.ms-powerpoint",
  odt: "application/vnd.oasis.opendocument.text",
  ods: "application/vnd.oasis.opendocument.spreadsheet",
  html: "text/html",
  htm: "text/html",
  txt: "text/plain",
  csv: "text/csv",
  json: "application/json",
  eml: "message/rfc822",
  msg: "application/vnd.ms-outlook",
  rtf: "application/rtf",
  epub: "application/epub+zip",
};

export function sniffMime(path: string): { mime: string; ext: string } {
  const ext = path.toLowerCase().split(".").pop() ?? "";
  let header: Buffer;
  try {
    header = Buffer.from(readFileSync(path).subarray(0, 16));
  } catch {
    return { mime: EXT_MIME[ext] ?? "application/octet-stream", ext };
  }

  if (header.subarray(0, 4).toString("latin1") === "%PDF") {
    return { mime: "application/pdf", ext };
  }
  if (header[0] === 0x89 && header[1] === 0x50 && header[2] === 0x4e && header[3] === 0x47) {
    return { mime: "image/png", ext };
  }
  if (header[0] === 0xff && header[1] === 0xd8 && header[2] === 0xff) {
    return { mime: "image/jpeg", ext };
  }
  if (header[0] === 0x47 && header[1] === 0x49 && header[2] === 0x46) {
    return { mime: "image/gif", ext };
  }
  if (header.subarray(0, 4).toString("latin1") === "II*\x00" || header.subarray(0, 4).toString("latin1") === "MM\x00*") {
    return { mime: "image/tiff", ext };
  }
  if (header.subarray(0, 2).toString("latin1") === "BM") {
    return { mime: "image/bmp", ext };
  }
  if (header[0] === 0x50 && header[1] === 0x4b) {
    // ZIP container: docx/xlsx/pptx/odt/epub — let extension decide, else generic zip
    return { mime: EXT_MIME[ext] ?? "application/zip", ext };
  }
  if (header.subarray(0, 5).toString("latin1").startsWith("{\\rtf")) {
    return { mime: "application/rtf", ext };
  }
  return { mime: EXT_MIME[ext] ?? "application/octet-stream", ext };
}

export function isImage(mime: string): boolean {
  return mime.startsWith("image/");
}

/** Formats Mistral OCR can ingest (PDFs and raster images). */
export function mistralSupported(mime: string): boolean {
  return mime === "application/pdf" || isImage(mime);
}
