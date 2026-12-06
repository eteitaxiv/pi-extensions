/**
 * Apache Tika server client (plain REST, zero dependencies).
 *
 * Two endpoints per file:
 *   PUT /tika        (Accept: text/plain)         -> extracted text
 *   PUT /rmeta/text  (Accept: application/json)   -> metadata (routing signals)
 */

import { readFileSync } from "node:fs";

export interface TikaResult {
  text: string;
  meta: Record<string, unknown>;
}

export class TikaError extends Error {
  readonly status?: number;

  constructor(message: string, status?: number) {
    super(message);
    this.name = "TikaError";
    this.status = status;
  }
}

export async function tikaExtract(
  tikaUrl: string,
  path: string,
  mime: string,
  signal: AbortSignal,
  timeoutMs = 120_000,
): Promise<TikaResult> {
  // Text comes from /tika (plain), metadata from /rmeta/text (array of
  // objects; /tika with a JSON accept header does not return valid JSON).
  // Metadata is best-effort: routing still works without it.
  const base = tikaUrl.replace(/\/$/, "");
  const body = readFileSync(path);

  const textPromise = fetch(`${base}/tika`, {
    method: "PUT",
    headers: { "Content-Type": mime, Accept: "text/plain" },
    body,
    signal,
  }).then(
    async (res) => {
      if (!res.ok) {
        const detail = await res.text().catch(() => "");
        throw new TikaError(`Tika HTTP ${res.status}: ${detail.slice(0, 300)}`, res.status);
      }
      return res.text();
    },
    (err) => {
      throw new TikaError(
        `Tika server at ${base} is unreachable: ${err instanceof Error ? err.message : String(err)}`,
      );
    },
  );

  const metaPromise = fetch(`${base}/rmeta/text`, {
    method: "PUT",
    headers: { "Content-Type": mime, Accept: "application/json" },
    body,
    signal,
  })
    .then(async (res) => {
      if (!res.ok) return {};
      const arr = await res.json().catch(() => null);
      if (Array.isArray(arr) && arr.length > 0) return arr[0] as Record<string, unknown>;
      return {};
    })
    .catch(() => ({}) as Record<string, unknown>);

  const [text, meta] = await Promise.all([textPromise, metaPromise]);
  return { text, meta };
}

export async function tikaPing(tikaUrl: string): Promise<string | null> {
  try {
    const res = await fetch(`${tikaUrl.replace(/\/$/, "")}/version`, {
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return null;
    return (await res.text()).trim();
  } catch {
    return null;
  }
}
