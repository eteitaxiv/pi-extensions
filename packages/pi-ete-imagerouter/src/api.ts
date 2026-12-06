/**
 * ImageRouter REST client (api.imagerouter.io), built on Node's global fetch.
 *
 * Endpoints (OpenAI-compatible image API):
 *   GET  /v1/models?type=image&sort=date&limit=1000   public catalog, object keyed by model id
 *   POST /v1/openai/images/generations                  JSON body, text-to-image
 *   POST /v1/openai/images/edits                        multipart, text-to-image and image-to-image
 *
 * The returned format is NOT guaranteed to match output_format (the free
 * test/test model answers JPEG even when png was requested), so callers must
 * sniff the bytes (see files.ts) instead of trusting the request.
 */

export const API_BASE = "https://api.imagerouter.io";

const MODELS_TTL_MS = 10 * 60_000;
const MODELS_TIMEOUT_MS = 20_000;
const GENERATE_TIMEOUT_MS = 180_000;
const EDIT_TIMEOUT_MS = 240_000;
const DOWNLOAD_TIMEOUT_MS = 60_000;

export type Quality = "auto" | "low" | "medium" | "high";
export type OutputFormat = "png" | "jpeg" | "webp";

export interface ModelProvider {
  id: string;
  model_name: string;
  pricing: Pricing;
}

export interface Pricing {
  type: "fixed" | "post_generation" | "calculated" | string;
  value?: number;
  range?: { min?: number; average?: number; max?: number };
}

export interface ImageModelInfo {
  providers?: ModelProvider[];
  release_date?: string;
  sizes?: string[];
  output?: string[];
  supported_params?: { text?: boolean; mask?: boolean; quality?: boolean; edit?: boolean };
}

export type ImageModelCatalog = Record<string, ImageModelInfo>;

export class ImageRouterError extends Error {
  readonly status?: number;
  readonly errorType?: string;

  constructor(message: string, status?: number, errorType?: string) {
    super(message);
    this.name = "ImageRouterError";
    this.status = status;
    this.errorType = errorType;
  }
}

export interface GenerateOptions {
  apiKey: string;
  model: string;
  prompt?: string;
  size?: string;
  quality?: Quality;
  outputFormat: OutputFormat;
  signal?: AbortSignal;
}

export interface EditOptions extends GenerateOptions {
  images: Array<{ name: string; mime: string; bytes: Buffer }>;
  mask?: { name: string; mime: string; bytes: Buffer };
}

export interface GenerationResult {
  images: Array<{ bytes: Buffer }>;
  cost?: number;
  latencyMs?: number;
}

let catalogCache: { at: number; data: ImageModelCatalog } | null = null;

function timedSignal(signal: AbortSignal | undefined, timeoutMs: number): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

async function send(
  path: string,
  init: { method?: string; headers?: Record<string, string>; body?: BodyInit; signal?: AbortSignal; timeoutMs: number }
): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(API_BASE + path, {
      method: init.method ?? "GET",
      headers: { Accept: "application/json", ...init.headers },
      body: init.body,
      signal: timedSignal(init.signal, init.timeoutMs),
    });
  } catch (err) {
    const e = err as Error & { name?: string };
    if (e?.name === "TimeoutError") {
      throw new ImageRouterError(`ImageRouter request timed out after ${Math.round(init.timeoutMs / 1000)} s (${path})`);
    }
    if (e?.name === "AbortError") throw new ImageRouterError("ImageRouter request was aborted");
    throw new ImageRouterError(`ImageRouter request failed: ${e?.message ?? String(err)}`);
  }
  if (!res.ok) {
    let message = `HTTP ${res.status} ${res.statusText}`.trim();
    let type: string | undefined;
    const text = await res.text().catch(() => "");
    try {
      const parsed = JSON.parse(text) as { error?: { message?: string; type?: string } | string; message?: string };
      const err = parsed?.error;
      if (typeof err === "string") message = err;
      else if (err && typeof err === "object") {
        if (err.message) message = err.message;
        type = err.type;
      } else if (parsed?.message) message = parsed.message;
    } catch {
      if (text) message += ` — ${text.slice(0, 300)}`;
    }
    throw new ImageRouterError(message, res.status, type);
  }
  return res;
}

function authHeaders(apiKey: string): Record<string, string> {
  return { Authorization: `Bearer ${apiKey}` };
}

/** Fetch the public image-model catalog. Cached for 10 minutes unless `fresh`. */
export async function fetchImageModelCatalog(opts: { fresh?: boolean; signal?: AbortSignal } = {}): Promise<ImageModelCatalog> {
  if (!opts.fresh && catalogCache && Date.now() - catalogCache.at < MODELS_TTL_MS) return catalogCache.data;
  const res = await send("/v1/models?type=image&sort=date&limit=1000", { signal: opts.signal, timeoutMs: MODELS_TIMEOUT_MS });
  const json = (await res.json()) as unknown;
  const data = toCatalog(json);
  catalogCache = { at: Date.now(), data };
  return data;
}

/** Accepts the live shape (object keyed by id) and tolerates a `{ data: [{ id, ... }] }` list. */
function toCatalog(json: unknown): ImageModelCatalog {
  if (Array.isArray((json as { data?: unknown })?.data)) {
    const out: ImageModelCatalog = {};
    for (const item of (json as { data: Array<Record<string, unknown>> }).data) {
      const { id, ...rest } = item;
      if (typeof id === "string") out[id] = rest as unknown as ImageModelInfo;
    }
    return out;
  }
  if (!json || typeof json !== "object" || Array.isArray(json)) {
    throw new ImageRouterError("Unexpected /v1/models response shape");
  }
  return json as ImageModelCatalog;
}

/** Text-to-image through the JSON endpoint. Returns raw bytes; the format is sniffed by the caller. */
export async function generate(opts: GenerateOptions): Promise<GenerationResult> {
  const body: Record<string, unknown> = {
    model: opts.model,
    response_format: "b64_json",
    output_format: opts.outputFormat,
  };
  if (opts.prompt) body.prompt = opts.prompt;
  if (opts.size && opts.size !== "auto") body.size = opts.size;
  if (opts.quality && opts.quality !== "auto") body.quality = opts.quality;

  const res = await send("/v1/openai/images/generations", {
    method: "POST",
    headers: { ...authHeaders(opts.apiKey), "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: opts.signal,
    timeoutMs: GENERATE_TIMEOUT_MS,
  });
  return parseGeneration(await res.json(), opts.signal);
}

/** Image-to-image through the multipart endpoint (also the unified text-to-image route). */
export async function edit(opts: EditOptions): Promise<GenerationResult> {
  const form = new FormData();
  form.set("model", opts.model);
  form.set("response_format", "b64_json");
  form.set("output_format", opts.outputFormat);
  if (opts.prompt) form.set("prompt", opts.prompt);
  if (opts.size && opts.size !== "auto") form.set("size", opts.size);
  if (opts.quality && opts.quality !== "auto") form.set("quality", opts.quality);
  opts.images.forEach((image) => form.append("image[]", new File([Uint8Array.from(image.bytes)], image.name, { type: image.mime })));
  if (opts.mask) form.append("mask[]", new File([Uint8Array.from(opts.mask.bytes)], opts.mask.name, { type: opts.mask.mime }));

  const res = await send("/v1/openai/images/edits", {
    method: "POST",
    headers: authHeaders(opts.apiKey),
    body: form,
    signal: opts.signal,
    timeoutMs: EDIT_TIMEOUT_MS,
  });
  return parseGeneration(await res.json(), opts.signal);
}

async function parseGeneration(json: unknown, signal?: AbortSignal): Promise<GenerationResult> {
  const parsed = json as { data?: Array<{ b64_json?: string; url?: string }>; cost?: number; latency?: number };
  const items = Array.isArray(parsed?.data) ? parsed.data : [];
  const images: GenerationResult["images"] = [];
  for (const item of items) {
    if (typeof item?.b64_json === "string" && item.b64_json) {
      images.push({ bytes: Buffer.from(item.b64_json, "base64") });
    } else if (typeof item?.url === "string" && item.url) {
      images.push({ bytes: await download(item.url, signal) });
    }
  }
  if (images.length === 0) throw new ImageRouterError("ImageRouter returned no image data");
  return {
    images,
    cost: typeof parsed?.cost === "number" ? parsed.cost : undefined,
    latencyMs: typeof parsed?.latency === "number" ? parsed.latency : undefined,
  };
}

/** Fallback for providers that ignore response_format and only give a hosted URL. */
async function download(url: string, signal?: AbortSignal): Promise<Buffer> {
  let res: Response;
  try {
    res = await fetch(url, { signal: timedSignal(signal, DOWNLOAD_TIMEOUT_MS) });
  } catch (err) {
    throw new ImageRouterError(`Could not download the generated image: ${(err as Error).message}`);
  }
  if (!res.ok) throw new ImageRouterError(`Could not download the generated image (HTTP ${res.status})`, res.status);
  return Buffer.from(await res.arrayBuffer());
}
