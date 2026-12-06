/**
 * pi ImageRouter extension
 *
 * ImageRouter (api.imagerouter.io) is a router for image models: one OpenAI-
 * compatible API, ~165 models (FLUX, Seedream, Qwen-Image, nano-banana, gpt-image,
 * Ideogram, …), pay-per-image or free tier. This extension wires it into pi with
 * the smallest possible surface:
 *
 *   /imagerouter              configure the API key and the enabled model
 *   /imagerouter key <key>    … non-interactively
 *   /imagerouter model <id>   … with tab-completion from the live catalog
 *   /imagerouter status
 *
 * Tools (exactly three, nothing else):
 *   imagerouter_abilities   what the enabled model can do (free, public catalog)
 *   imagerouter_generate    ONE image from a text prompt
 *   imagerouter_edit        ONE image from 1–16 input images (+ optional mask)
 *
 * Full-size files are saved to the output directory; the conversation gets a
 * ≤1024 px preview plus a one-line report (path, size, cost). The system-prompt
 * section carries the economy rule: one image per explicit request, no variants
 * or retries unless the user asks.
 */

import type { ExtensionAPI, ExtensionCommandContext, AgentToolResult } from "@earendil-works/pi-coding-agent";
import { resizeImage } from "@earendil-works/pi-coding-agent";
import { StringEnum } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { isAbsolute, resolve } from "node:path";

import { readConfig, writeConfig, requireConfig, maskKey, statusText, CONFIG_PATH, type OutputFormat } from "./src/config.ts";
import {
  fetchImageModelCatalog,
  generate,
  edit,
  ImageRouterError,
  type ImageModelCatalog,
  type ImageModelInfo,
  type GenerationResult,
  type Quality,
} from "./src/api.ts";
import { abilitiesOf, describeAbilities, preflight, findModel, type Abilities, type PreflightPlan } from "./src/abilities.ts";
import { slugify, detectImage, imageDimensions, readInputImage, saveImage } from "./src/files.ts";

const PREVIEW_MAX_PX = 1024;
const PREVIEW_MAX_B64_BYTES = 1_200_000;
const MAX_INPUT_IMAGES = 16;

// ---------------------------------------------------------------------------
// System prompt: the economy rule (static, cache-stable) + the enabled model
// ---------------------------------------------------------------------------

const SECTION_RULES =
  "ImageRouter (api.imagerouter.io) generates and edits images on request. " +
  "Make exactly ONE image per explicit request: never produce variants, retries or follow-up images " +
  "unless the user asks for them — every call spends credit. " +
  "imagerouter_abilities is free: consult it before relying on size, quality or mask options. " +
  "Full-size files are saved to the output directory the tool reports.";

function sectionBody(): string {
  const cfg = readConfig();
  return cfg.apiKey && cfg.model
    ? `${SECTION_RULES}\nEnabled model: ${cfg.model}.`
    : `${SECTION_RULES}\nStatus: NOT configured — if the user wants an image, ask them to run /imagerouter first.`;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Abilities for the configured model, or undefined when the catalog cannot tell (never blocks a paid call on a catalog hiccup). */
async function loadAbilitiesSoft(model: string, signal?: AbortSignal): Promise<Abilities | undefined> {
  try {
    const catalog = await fetchImageModelCatalog({ signal });
    const info = catalog[model];
    return info ? abilitiesOf(model, info) : undefined;
  } catch {
    return undefined;
  }
}

function resolveInputPath(raw: string, cwd: string): string {
  const trimmed = raw.trim().replace(/^@/, "");
  return isAbsolute(trimmed) ? trimmed : resolve(cwd, trimmed);
}

interface ImageDetails {
  model: string;
  prompt?: string;
  paths: string[];
  width?: number;
  height?: number;
  cost?: number;
  latencyMs?: number;
  notes: string[];
}

/** Save every returned image, build the report and the preview blocks. */
async function finish(
  result: GenerationResult,
  meta: { model: string; outputDir: string; prompt?: string; slug: string; notes: string[]; wallMs: number }
): Promise<AgentToolResult<ImageDetails>> {
  const content: AgentToolResult<ImageDetails>["content"] = [];
  const paths: string[] = [];
  let firstDims: { width: number; height: number } | undefined;
  const descriptions: string[] = [];

  for (const image of result.images) {
    const fmt = detectImage(image.bytes) ?? { mime: "image/png", ext: "png" };
    const dims = imageDimensions(image.bytes);
    firstDims ??= dims;
    const path = await saveImage(image.bytes, meta.outputDir, meta.model, meta.slug, fmt.ext);
    paths.push(path);
    descriptions.push(`${dims ? `${dims.width}x${dims.height}` : "size unknown"} ${fmt.ext}`);
    content.push({
      type: "image",
      data: await previewData(image.bytes, fmt.mime),
      mimeType: fmt.mime,
    });
  }

  const cost = result.cost === undefined ? "cost unknown" : result.cost === 0 ? "cost $0 (free)" : `cost $${result.cost.toFixed(4)}`;
  const timing = result.latencyMs !== undefined ? ` · ${result.latencyMs < 1000 ? `${result.latencyMs} ms` : `${(result.latencyMs / 1000).toFixed(1)} s`}` : "";
  const lines = [
    ...paths.map((p, i) => `Saved: ${p}${descriptions.length > 1 ? ` (${descriptions[i]})` : ""}`),
    `${meta.model} · ${descriptions[0] ?? ""} · ${cost}${timing} · wall ${(meta.wallMs / 1000).toFixed(1)} s`,
    ...meta.notes,
  ];
  content.unshift({ type: "text", text: lines.join("\n") });

  return {
    content,
    details: {
      model: meta.model,
      prompt: meta.prompt,
      paths,
      width: firstDims?.width,
      height: firstDims?.height,
      cost: result.cost,
      latencyMs: result.latencyMs,
      notes: meta.notes,
    },
  };
}

/** ≤1024 px JPEG/PNG copy for the conversation (the full-size original goes to disk). */
async function previewData(bytes: Buffer, mime: string): Promise<string> {
  try {
    const resized = await resizeImage(new Uint8Array(bytes), mime, {
      maxWidth: PREVIEW_MAX_PX,
      maxHeight: PREVIEW_MAX_PX,
      maxBytes: PREVIEW_MAX_B64_BYTES,
      jpegQuality: 85,
    });
    if (resized?.data) return resized.data;
  } catch {
    /* fall through to the raw bytes */
  }
  return bytes.toString("base64");
}

function progress(text: string, model: string, prompt?: string): AgentToolResult<ImageDetails> {
  return { content: [{ type: "text", text }], details: { model, prompt, paths: [], notes: [] } };
}

const SIZE_PARAM = Type.Optional(
  Type.String({
    description:
      '"auto" (default) or "WIDTHxHEIGHT" such as "1024x1024" or "1536x1024". ' +
      "Use a size listed by imagerouter_abilities; unlisted sizes are refused before any credit is spent.",
  })
);
const QUALITY_PARAM = Type.Optional(
  StringEnum(["auto", "low", "medium", "high"], {
    description: '"auto" (default). Dropped automatically when the model lacks quality support.',
  })
);

// ---------------------------------------------------------------------------
// Extension
// ---------------------------------------------------------------------------

export default function imagerouterExtension(pi: ExtensionAPI) {
  // Mutate the structured options in place: returning { systemPrompt } would
  // replace the whole prompt and drop every other extension's section.
  pi.on("before_agent_start", (event) => {
    event.systemPromptOptions.sections.imagerouter = sectionBody();
  });

  // --- Tool 1: abilities -----------------------------------------------------
  pi.registerTool({
    name: "imagerouter_abilities",
    label: "ImageRouter: model abilities",
    description:
      "Report what the ImageRouter model enabled via /imagerouter can do: text prompt, image editing, mask, " +
      "the quality option, its allowed sizes, and per-image pricing. Free (public catalog), read-only, no image is made.",
       parameters: Type.Object({}),
    annotations: { readOnlyHint: true, openWorldHint: true },
    async execute(_toolCallId, _params, signal): Promise<AgentToolResult<{ model: string }>> {
      const { model } = requireConfig();
      const catalog = await fetchImageModelCatalog({ fresh: true, signal });
      const info = catalog[model];
      if (!info) {
        const { matches } = findModel(catalog, model);
        const hint = matches.length ? ` Closest catalog entries: ${matches.slice(0, 8).join(", ")}.` : "";
        throw new Error(`"${model}" is not in ImageRouter's image catalog.${hint} Run /imagerouter model <id> to pick another.`);
      }
      return {
        content: [{ type: "text", text: describeAbilities(abilitiesOf(model, info)) }],
        details: { model },
      };
    },
  });

  // --- Tool 2: generate ------------------------------------------------------
  pi.registerTool({
    name: "imagerouter_generate",
    label: "ImageRouter: generate image",
    description:
      "Generate ONE image from a text prompt with the ImageRouter model enabled via /imagerouter. " +
      "Spends credit per image. Returns a preview plus the saved file path; ask before making another.",
       parameters: Type.Object({
      prompt: Type.String({ description: "Text-to-image prompt. Describe subject, style, composition, lighting." }),
      size: SIZE_PARAM,
      quality: QUALITY_PARAM,
    }),
    annotations: { openWorldHint: true, idempotentHint: false },
    async execute(_toolCallId, params, signal, onUpdate, _ctx): Promise<AgentToolResult<ImageDetails>> {
      const cfg = requireConfig();
      const prompt = params.prompt?.trim();
      if (!prompt) throw new Error("prompt must not be empty");

      const abilities = await loadAbilitiesSoft(cfg.model, signal);
      const plan: PreflightPlan = abilities
        ? preflight(abilities, { mode: "generate", prompt, size: params.size as string | undefined, quality: params.quality as Quality | undefined })
        : { prompt, size: params.size as string | undefined, quality: params.quality as Quality | undefined, notes: [] };

      onUpdate?.(progress(`Generating 1 image with ${cfg.model}${plan.size ? ` at ${plan.size}` : ""}…`, cfg.model, prompt));
      const started = Date.now();
      const result = await generate({
        apiKey: cfg.apiKey,
        model: cfg.model,
        prompt: plan.prompt,
        size: plan.size,
        quality: plan.quality,
        outputFormat: cfg.outputFormat,
        signal,
      });
      return finish(result, {
        model: cfg.model,
        outputDir: cfg.outputDir,
        prompt,
        slug: slugify(prompt),
        notes: plan.notes,
        wallMs: Date.now() - started,
      });
    },
  });

  // --- Tool 3: edit ----------------------------------------------------------
  pi.registerTool({
    name: "imagerouter_edit",
    label: "ImageRouter: edit image",
    description:
      "Edit, transform or combine existing image(s) with the ImageRouter model enabled via /imagerouter " +
      "(image-to-image): 1–16 local image paths plus an instruction, optional mask for inpainting. " +
      "Returns ONE result image; spends credit per call.",
    parameters: Type.Object({
      images: Type.Array(Type.String(), {
        minItems: 1,
        maxItems: MAX_INPUT_IMAGES,
        description: "Local image file paths (PNG/JPEG/WebP/GIF) to edit, restyle or combine.",
      }),
      prompt: Type.Optional(
        Type.String({ description: "Editing instruction. Omit only for models that take no text prompt (see imagerouter_abilities)." })
      ),
      mask: Type.Optional(
        Type.String({ description: "Local image path used as the inpainting mask. Only for models with mask ✓." })
      ),
      size: SIZE_PARAM,
      quality: QUALITY_PARAM,
    }),
    annotations: { openWorldHint: true, idempotentHint: false },
    async execute(_toolCallId, params, signal, onUpdate, ctx): Promise<AgentToolResult<ImageDetails>> {
      const cfg = requireConfig();
      const paths = (params.images ?? []).map((p) => resolveInputPath(p, ctx.cwd));
      if (paths.length === 0) throw new Error("images: at least one local image path is required");
      if (paths.length > MAX_INPUT_IMAGES) throw new Error(`images: at most ${MAX_INPUT_IMAGES} inputs (got ${paths.length})`);
      const prompt = params.prompt?.trim() || undefined;
      const maskPath = params.mask ? resolveInputPath(params.mask, ctx.cwd) : undefined;

      const abilities = await loadAbilitiesSoft(cfg.model, signal);
      const plan: PreflightPlan = abilities
        ? preflight(abilities, { mode: "edit", prompt, size: params.size as string | undefined, quality: params.quality as Quality | undefined, mask: Boolean(maskPath) })
        : { prompt, size: params.size as string | undefined, quality: params.quality as Quality | undefined, notes: [] };

      const images = paths.map((p) => readInputImage(p));
      const mask = maskPath ? readInputImage(maskPath) : undefined;

      onUpdate?.(
        progress(
          `Editing ${images.length} image${images.length > 1 ? "s" : ""} with ${cfg.model}${mask ? " + mask" : ""}${plan.size ? ` at ${plan.size}` : ""}…`,
          cfg.model,
          prompt
        )
      );
      const started = Date.now();
      const result = await edit({
        apiKey: cfg.apiKey,
        model: cfg.model,
        prompt: plan.prompt,
        size: plan.size,
        quality: plan.quality,
        outputFormat: cfg.outputFormat,
        images: images.map((i) => ({ name: i.name, mime: i.mime, bytes: i.bytes })),
        mask: mask ? { name: mask.name, mime: mask.mime, bytes: mask.bytes } : undefined,
        signal,
      });
      return finish(result, {
        model: cfg.model,
        outputDir: cfg.outputDir,
        prompt,
        slug: slugify(prompt ?? `edit-${images.map((i) => i.name.replace(/\.[^.]+$/, "")).join("-")}`),
        notes: plan.notes,
        wallMs: Date.now() - started,
      });
    },
  });

  // --- Command ---------------------------------------------------------------
  pi.registerCommand("imagerouter", {
    description: "Configure ImageRouter: API key and model (/imagerouter [status | key <key> | model <id> | output <dir>])",
    getArgumentCompletions: async (rawPrefix: string) => {
      const prefix = rawPrefix.replace(/^\s+/, "");
      const parts = prefix.split(/\s+/);
      if (parts.length <= 1) {
        const subs = ["status", "key ", "model ", "output "].filter((s) => s.startsWith(prefix));
        return subs.length ? subs.map((s) => ({ value: s, label: s.trim() })) : null;
      }
      if (parts[0] === "model") {
        const query = prefix.slice("model".length).trim().toLowerCase();
        try {
          const catalog = await fetchImageModelCatalog();
          const ids = Object.keys(catalog)
            .filter((id) => id.toLowerCase().includes(query))
            .sort()
            .slice(0, 50);
          return ids.map((id) => ({ value: `model ${id}`, label: id }));
        } catch {
          return null;
        }
      }
      return null;
    },
    handler: async (args: string, ctx: ExtensionCommandContext) => {
      const trimmed = args.trim();
      const sub = trimmed.split(/\s+/)[0] ?? "";
      const rest = trimmed.slice(sub.length).trim();

      if (sub === "status") return report(ctx, statusText());
      if (sub === "key") {
        if (!rest) return report(ctx, "Usage: /imagerouter key <api key>", "warning");
        const cfg = writeConfig({ apiKey: rest });
        return report(ctx, `API key saved (${maskKey(cfg.apiKey)}) → ${CONFIG_PATH}. Model: ${cfg.model ?? "not set"}.`);
      }
      if (sub === "model") {
        if (!rest) return report(ctx, "Usage: /imagerouter model <vendor/name>", "warning");
        return setModel(ctx, rest);
      }
      if (sub === "output") {
        if (!rest) return report(ctx, "Usage: /imagerouter output <directory>", "warning");
        writeConfig({ outputDir: expandHome(rest) });
        return report(ctx, statusText());
      }
      if (trimmed) return report(ctx, `Unknown argument "${trimmed}". ${statusText()}`, "warning");

      if (!ctx.hasUI) {
        return report(ctx, `${statusText()}\nNon-interactive use: /imagerouter key <key> | /imagerouter model <id> | /imagerouter status`);
      }
      await wizard(ctx);
    },
  });
}

// ---------------------------------------------------------------------------
// Command UI
// ---------------------------------------------------------------------------

function expandHome(p: string): string {
  return p === "~" || p.startsWith("~/") ? resolve(process.env.HOME ?? "", p.slice(1)) : p;
}

function report(ctx: ExtensionCommandContext, text: string, kind: "info" | "warning" | "error" = "info"): void {
  if (ctx.hasUI) ctx.ui.notify(text, kind);
  else process.stderr.write(`${text}\n`);
}

function priceTag(info: ImageModelInfo): string {
  const abilities = abilitiesOf("_", info);
  const price = abilities.pricing === "unknown" ? "price unknown" : abilities.pricing.replace(" per image", "/img");
  return `${price}${abilities.edit ? "" : " · no edit"}`;
}

/** Validate against the live catalog, then persist. */
async function setModel(ctx: ExtensionCommandContext, id: string): Promise<void> {
  const cfg = readConfig();
  let chosen = id;
  let note = "";
  try {
    const catalog = await fetchImageModelCatalog({ fresh: true });
    const { exact, matches } = findModel(catalog, id);
    if (exact) chosen = exact;
    else if (!ctx.hasUI) {
      note = matches.length ? ` (not in catalog; closest: ${matches.slice(0, 5).join(", ")})` : " (not in catalog)";
    } else if (matches.length === 1 && (await ctx.ui.confirm("Did you mean…?", matches[0]))) {
      chosen = matches[0];
    } else if (matches.length > 1) {
      const picked = await ctx.ui.select(`No exact match for "${id}" — closest:`, matches.slice(0, 12));
      if (picked) chosen = picked;
      else return report(ctx, "Model unchanged.", "warning");
    } else if (!(await ctx.ui.confirm("Unknown model", `"${id}" is not in ImageRouter's catalog. Save anyway?`))) {
      return report(ctx, "Model unchanged.", "warning");
    }
  } catch (err) {
    if (err instanceof ImageRouterError) note = " (catalog unreachable; saved unverified)";
    else throw err;
  }
  const next = writeConfig({ model: chosen });
  report(ctx, `Model set: ${next.model}${note} · key: ${maskKey(next.apiKey)}${cfg.apiKey ? "" : " (run /imagerouter to add the API key)"}`);
}

async function askKey(ctx: ExtensionCommandContext): Promise<void> {
  const cfg = readConfig();
  const entered = await ctx.ui.input(
    `ImageRouter API key${cfg.apiKey ? ` — Enter keeps ${maskKey(cfg.apiKey)}` : " (imagerouter.io/api-keys)"}`,
    "paste the key, Esc to cancel"
  );
  if (entered === undefined) return;
  const key = entered.trim();
  if (!key) {
    if (!cfg.apiKey) report(ctx, "No key entered.", "warning");
    return;
  }
  if (!/^[A-Za-z0-9_-]{20,}$/.test(key)) {
    const ok = await ctx.ui.confirm("Unusual key", "That does not look like an ImageRouter key. Save anyway?");
    if (!ok) return;
  }
  const next = writeConfig({ apiKey: key });
  report(ctx, `API key saved (${maskKey(next.apiKey)}) → ${CONFIG_PATH}`);
}

async function askModel(ctx: ExtensionCommandContext): Promise<void> {
  const cfg = readConfig();
  let catalog: ImageModelCatalog | undefined;
  try {
    catalog = await fetchImageModelCatalog({ fresh: true });
  } catch (err) {
    report(ctx, `Catalog unreachable (${err instanceof Error ? err.message : String(err)}) — you can still type an id.`, "warning");
  }

  const options = ["Type a model id"];
  if (catalog) options.push(`Pick from the live catalog (${Object.keys(catalog).length} models)`);
  const how = await ctx.ui.select(`Model${cfg.model ? ` — current: ${cfg.model}` : " — not set"}`, options);
  if (how === undefined) return;

  if (how.startsWith("Pick") && catalog) {
    const ids = Object.keys(catalog).sort();
    const labels = ids.map((id) => `${id} — ${priceTag(catalog[id])}`);
    const picked = await ctx.ui.select("Model (type to filter)", labels);
    if (picked === undefined) return;
    const id = ids[labels.indexOf(picked)];
    const next = writeConfig({ model: id });
    return report(ctx, `Model set: ${next.model} · key: ${maskKey(next.apiKey)}`);
  }

  const typed = await ctx.ui.input("Model id (vendor/name, e.g. black-forest-labs/FLUX-2-klein-4b)", cfg.model ?? "");
  if (typed === undefined || !typed.trim()) return;
  await setModel(ctx, typed.trim());
}

async function askOutput(ctx: ExtensionCommandContext): Promise<void> {
  const cfg = readConfig();
  const dir = await ctx.ui.input("Output directory", cfg.outputDir);
  if (dir === undefined) return;
  if (dir.trim()) writeConfig({ outputDir: expandHome(dir.trim()) });
  const format = await ctx.ui.select("Output format requested from the API", ["png", "jpeg", "webp"], {});
  if (format) writeConfig({ outputFormat: format as OutputFormat });
  report(ctx, statusText());
}

async function wizard(ctx: ExtensionCommandContext): Promise<void> {
  // First run: straight to the two things that are missing.
  let cfg = readConfig();
  if (!cfg.apiKey) await askKey(ctx);
  cfg = readConfig();
  if (!cfg.model) await askModel(ctx);

  for (;;) {
    cfg = readConfig();
    const items = [
      `API key: ${maskKey(cfg.apiKey)}`,
      `Model: ${cfg.model ?? "not set"}`,
      `Output: ${cfg.outputDir} (${cfg.outputFormat})`,
      "Done",
    ];
    const choice = await ctx.ui.select("ImageRouter — what do you want to change?", items);
    if (choice === undefined || choice === "Done") break;
    if (choice.startsWith("API key")) await askKey(ctx);
    else if (choice.startsWith("Model")) await askModel(ctx);
    else if (choice.startsWith("Output")) await askOutput(ctx);
  }
  report(ctx, statusText());
}
