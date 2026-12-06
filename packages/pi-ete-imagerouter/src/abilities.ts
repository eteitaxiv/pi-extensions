/**
 * Model abilities: read the catalog entry, describe it compactly for the LLM,
 * and pre-flight a request so that unsupported options are dropped or refused
 * BEFORE any credit is spent.
 */

import type { ImageModelCatalog, ImageModelInfo, ModelProvider, Quality } from "./api.ts";

export interface Abilities {
  id: string;
  /** Takes a text prompt. */
  text: boolean;
  /** Accepts input images (image-to-image). */
  edit: boolean;
  /** Accepts an inpainting mask. */
  mask: boolean;
  /** Honors the quality option. */
  quality: boolean;
  /** Fixed sizes the model lists (without the "custom" marker). */
  sizes: string[];
  /** The model lists "custom", i.e. arbitrary WIDTHxHEIGHT is accepted. */
  customSize: boolean;
  pricing: string;
  releaseDate?: string;
  providers: string[];
}

/**
 * Lenient where a wrong guess costs nothing (the API rejects it), strict where
 * a wrong guess would be silently ignored (mask): `supported_params` is always
 * present in the live catalog, the defaults only matter for odd entries.
 */
export function abilitiesOf(id: string, info: ImageModelInfo): Abilities {
  const sp = info.supported_params ?? {};
  const listed = Array.isArray(info.sizes) ? info.sizes.filter((s) => typeof s === "string") : [];
  const providers = info.providers ?? [];
  return {
    id,
    text: sp.text !== false,
    edit: sp.edit !== false,
    mask: sp.mask === true,
    quality: sp.quality !== false,
    sizes: listed.filter((s) => s !== "custom"),
    customSize: listed.includes("custom"),
    pricing: formatPricing(providers),
    releaseDate: info.release_date,
    providers: providers.map((p) => p.id),
  };
}

/** Up to 4 decimals, trailing zeros stripped: 0.0482 -> $0.0482, 0.17 -> $0.17, 2 -> $2, 0 -> $0. */
function money(n: number): string {
  if (n === 0) return "$0";
  return "$" + n.toFixed(4).replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "");
}

export function formatPricing(providers: ModelProvider[]): string {
  if (providers.length === 0) return "unknown";
  const parts = providers.map((p) => {
    const pr = p.pricing ?? { type: "fixed" };
    let text: string;
    if (pr.type === "fixed") {
      const value = pr.value ?? 0;
      text = value === 0 ? "free" : `${money(value)} per image`;
    } else if (pr.range) {
      const { min, average, max } = pr.range;
      const avg = average ?? min ?? max;
      text = avg != null ? `~${money(avg)} per image` : "price unknown";
      if (min != null && max != null && min !== max) text += ` (${money(min)}–${money(max)})`;
    } else if (pr.value != null) {
      text = `${money(pr.value)} per image`;
    } else {
      text = "price unknown";
    }
    return providers.length > 1 ? `${p.id}: ${text}` : text;
  });
  return parts.join(" | ");
}

/** Compact multi-line block the LLM reads from imagerouter_abilities. */
export function describeAbilities(a: Abilities): string {
  const mark = (v: boolean) => (v ? "✓" : "✗");
  let sizes: string;
  if (a.sizes.length === 0) sizes = a.customSize ? "any WxH (custom)" : "none listed — use auto";
  else {
    sizes = a.sizes.slice(0, 40).join(", ");
    if (a.sizes.length > 40) sizes += ` … +${a.sizes.length - 40} more`;
    if (a.customSize) sizes += ", custom (any WxH)";
  }
  const lines = [
    `Model: ${a.id}`,
    `Abilities: text prompt ${mark(a.text)} · image edit ${mark(a.edit)} · mask ${mark(a.mask)} · quality ${mark(a.quality)}`,
    `Sizes: ${sizes}`,
    `Pricing: ${a.pricing}${a.providers.length ? ` · via ${a.providers.join(", ")}` : ""}${a.releaseDate ? ` · released ${a.releaseDate}` : ""}`,
  ];
  const notes: string[] = [];
  if (!a.edit) notes.push("imagerouter_edit will refuse: this model cannot take input images.");
  if (!a.mask) notes.push("Do not pass a mask to imagerouter_edit.");
  if (!a.quality) notes.push("The quality option is ignored by this model.");
  if (!a.text) notes.push("This model takes no text prompt; any prompt is dropped.");
  if (a.id.endsWith(":free")) notes.push(":free models have a small daily request limit (3/day observed) — spend them deliberately.");
  if (notes.length) lines.push(`Notes: ${notes.join(" ")}`);
  return lines.join("\n");
}

/** Exact match, or candidates for a mistyped id (case-insensitive, substring, or basename). */
export function findModel(catalog: ImageModelCatalog, query: string): { exact?: string; matches: string[] } {
  const q = query.trim().toLowerCase();
  const ids = Object.keys(catalog);
  const exact = ids.find((id) => id.toLowerCase() === q);
  if (exact) return { exact, matches: [exact] };
  const base = q.includes("/") ? q.slice(q.indexOf("/") + 1) : q;
  const matches = ids.filter((id) => {
    const lower = id.toLowerCase();
    return lower.includes(q) || lower.split("/").pop() === base;
  });
  return { matches };
}

export class PreflightError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PreflightError";
  }
}

export interface PreflightParams {
  mode: "generate" | "edit";
  prompt?: string;
  size?: string;
  quality?: string;
  mask?: boolean;
}

export interface PreflightPlan {
  prompt?: string;
  size?: string;
  quality?: Quality;
  notes: string[];
}

export function normalizeSize(value: string): string | undefined {
  const m = /^\s*(\d{2,5})\s*[x×]\s*(\d{2,5})\s*$/i.exec(value);
  return m ? `${Number(m[1])}x${Number(m[2])}` : undefined;
}

/**
 * Reconcile a request with the model's abilities. Soft mismatches are dropped
 * and reported in `notes`; hard ones (mask on a mask-less model, an unlisted
 * size on a fixed-size model, editing with a text-to-image-only model) throw
 * so nothing is sent.
 */
export function preflight(a: Abilities, p: PreflightParams): PreflightPlan {
  const plan: PreflightPlan = { notes: [] };

  if (a.text) {
    if (p.mode === "generate" && !p.prompt) throw new PreflightError(`${a.id} needs a text prompt.`);
    plan.prompt = p.prompt;
  } else if (p.prompt) {
    plan.notes.push("prompt dropped: the model takes no text prompt");
  }

  if (p.mode === "edit") {
    if (!a.edit) {
      throw new PreflightError(
        `${a.id} cannot edit images (abilities: edit ✗). Use imagerouter_generate, or ask the user to switch the model with /imagerouter.`
      );
    }
    if (p.mask && !a.mask) throw new PreflightError(`${a.id} does not support masks (abilities: mask ✗).`);
  }

  if (p.size && p.size !== "auto") {
    const size = normalizeSize(p.size);
    if (!size) throw new PreflightError(`size must be "auto" or WIDTHxHEIGHT, e.g. "1024x1024" (got "${p.size}").`);
    if (a.sizes.length && !a.sizes.includes(size)) {
      if (a.customSize) plan.notes.push(`size ${size} is not in the model's list, but it accepts custom sizes`);
      else {
        const valid = a.sizes.slice(0, 40).join(", ") + (a.sizes.length > 40 ? ", …" : "");
        throw new PreflightError(`${a.id} does not support ${size}. Valid sizes: ${valid}.`);
      }
    }
    plan.size = size;
  }

  if (p.quality && p.quality !== "auto") {
    if (a.quality) plan.quality = p.quality as Quality;
    else plan.notes.push("quality dropped: unsupported by this model");
  }

  return plan;
}
