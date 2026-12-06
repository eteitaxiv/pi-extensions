/**
 * Output files: naming, format sniffing (never trust output_format), image
 * dimensions, and reading input images for edits.
 */

import { existsSync, readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { basename, extname, join } from "node:path";

const MAX_INPUT_BYTES = 25 * 1024 * 1024;

/** Lowercase file-name slug from a prompt: letters/digits kept, runs of the rest become "-"; cut at a word boundary. */
export function slugify(text: string, max = 48): string {
  let slug = text
    .toLowerCase()
    .replace(/ı/g, "i") // Turkish dotless i has no decomposition; everything else (ç ş ğ ö ü â…) is stripped by NFKD below
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "") // strip accents so Turkish/äöü do not vanish entirely
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (slug.length > max) {
    slug = slug.slice(0, max);
    const boundary = slug.lastIndexOf("-");
    if (boundary >= Math.floor(max * 0.6)) slug = slug.slice(0, boundary);
  }
  return slug || "image";
}

/** "black-forest-labs/FLUX-2-klein-4b:free" -> "flux-2-klein-4b-free" */
export function modelTag(id: string): string {
  return basename(id).toLowerCase().replace(/[^a-z0-9.]+/g, "-").replace(/^-+|-+$/g, "") || "model";
}

export interface ImageFormat {
  mime: string;
  ext: string;
}

/** Magic-byte detection for the formats ImageRouter deals in. */
export function detectImage(bytes: Buffer): ImageFormat | undefined {
  if (bytes.length >= 12 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return { mime: "image/png", ext: "png" };
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { mime: "image/jpeg", ext: "jpg" };
  }
  if (bytes.length >= 12 && bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP") {
    return { mime: "image/webp", ext: "webp" };
  }
  if (bytes.length >= 10 && bytes.toString("ascii", 0, 4) === "GIF8") {
    return { mime: "image/gif", ext: "gif" };
  }
  return undefined;
}

export interface Dimensions {
  width: number;
  height: number;
}

/** Pixel size from the container header (PNG, JPEG, WebP, GIF); undefined when unparsable. */
export function imageDimensions(bytes: Buffer): Dimensions | undefined {
  const fmt = detectImage(bytes);
  if (!fmt) return undefined;
  try {
    switch (fmt.mime) {
      case "image/png":
        return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
      case "image/gif":
        return { width: bytes.readUInt16LE(6), height: bytes.readUInt16LE(8) };
      case "image/webp": {
        const chunk = bytes.toString("ascii", 12, 16);
        if (chunk === "VP8 ") return { width: bytes.readUInt16LE(26) & 0x3fff, height: bytes.readUInt16LE(28) & 0x3fff };
        if (chunk === "VP8L") {
          const b0 = bytes[21], b1 = bytes[22], b2 = bytes[23], b3 = bytes[24];
          return {
            width: 1 + (((b1 & 0x3f) << 8) | b0),
            height: 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6)),
          };
        }
        if (chunk === "VP8X") {
          return { width: 1 + bytes.readUIntLE(24, 3), height: 1 + bytes.readUIntLE(27, 3) };
        }
        return undefined;
      }
      case "image/jpeg": {
        let offset = 2;
        while (offset + 9 < bytes.length) {
          if (bytes[offset] !== 0xff) {
            offset++;
            continue;
          }
          const marker = bytes[offset + 1];
          // standalone markers without a length field
          if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
            offset += 2;
            continue;
          }
          const length = bytes.readUInt16BE(offset + 2);
          const isSof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
          if (isSof) return { height: bytes.readUInt16BE(offset + 5), width: bytes.readUInt16BE(offset + 7) };
          if (length < 2) return undefined;
          offset += 2 + length;
        }
        return undefined;
      }
    }
  } catch {
    return undefined;
  }
  return undefined;
}

export interface InputImage {
  path: string;
  name: string;
  mime: string;
  bytes: Buffer;
}

/** Read a local file that must be a PNG/JPEG/WebP/GIF; throws a clear error otherwise. */
export function readInputImage(path: string): InputImage {
  if (!existsSync(path)) throw new Error(`Image not found: ${path}`);
  const bytes = readFileSync(path);
  if (bytes.length > MAX_INPUT_BYTES) {
    throw new Error(`${path} is ${(bytes.length / 1048576).toFixed(1)} MB; the limit per input image is 25 MB`);
  }
  const fmt = detectImage(bytes);
  if (!fmt) throw new Error(`${path} is not a PNG/JPEG/WebP/GIF image (format sniffed from its bytes)`);
  const name = basename(path).replace(/[^\w.\-]+/g, "_");
  return { path, name, mime: fmt.mime, bytes };
}

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

/** Local-time stamp, e.g. 20261206-131507. */
export function timeStamp(d = new Date()): string {
  return (
    `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}` +
    `-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`
  );
}

/** Write the bytes under `dir` as <stamp>_<model>_<slug>.<ext>, never overwriting an existing file. */
export async function saveImage(bytes: Buffer, dir: string, model: string, slug: string, ext: string): Promise<string> {
  await mkdir(dir, { recursive: true });
  const stem = `${timeStamp()}_${modelTag(model)}_${slug}`;
  let candidate = join(dir, `${stem}.${ext}`);
  for (let n = 2; existsSync(candidate); n++) candidate = join(dir, `${stem}_${n}.${ext}`);
  await writeFile(candidate, bytes);
  return candidate;
}

/** Short "<width>x<height> <ext>, <MB>" description for reports. */
export function describeFile(path: string, dims: Dimensions | undefined): string {
  const size = existsSync(path) ? readFileSync(path).length : 0;
  const dim = dims ? `${dims.width}x${dims.height}` : "size unknown";
  return `${dim} ${extname(path).slice(1)}, ${(size / 1048576).toFixed(size < 1048576 ? 2 : 1)} MB`;
}
