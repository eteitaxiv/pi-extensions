/**
 * Configuration with file persistence (~/.pi/imagerouter-config.json, chmod 600).
 * Mirrors the pi-ocr convention. The file is re-read on every access so that
 * hand edits and /imagerouter writes are always honored.
 */

import { existsSync, readFileSync, writeFileSync, chmodSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, dirname } from "node:path";

export type OutputFormat = "png" | "jpeg" | "webp";

export interface ImageRouterConfig {
  /** ImageRouter API key (imagerouter.io/api-keys). */
  apiKey?: string;
  /** Enabled image model id, e.g. "black-forest-labs/FLUX-2-klein-4b" or "bytedance/seedream-5.0-pro". */
  model?: string;
  /** Directory where full-size generated files are saved. Default: ~/Workspace/images */
  outputDir?: string;
  /** Format requested from the API for saved files. Default: png */
  outputFormat?: OutputFormat;
}

export const CONFIG_PATH = process.env.PI_IMAGEROUTER_CONFIG ??
  (process.env.PI_CODING_AGENT_DIR
    ? join(process.env.PI_CODING_AGENT_DIR, "imagerouter-config.json")
    : join(homedir(), ".pi", "imagerouter-config.json"));

const DEFAULT_OUTPUT_DIR = join(homedir(), "Workspace", "images");
const DEFAULT_OUTPUT_FORMAT: OutputFormat = "png";

function normalize(config: ImageRouterConfig): ImageRouterConfig {
  const out = { ...config };
  out.apiKey = typeof out.apiKey === "string" ? out.apiKey.trim() || undefined : undefined;
  out.model = typeof out.model === "string" ? out.model.trim() || undefined : undefined;
  if (typeof out.outputDir !== "string" || !out.outputDir.trim()) out.outputDir = DEFAULT_OUTPUT_DIR;
  if (out.outputFormat !== "png" && out.outputFormat !== "jpeg" && out.outputFormat !== "webp") {
    out.outputFormat = DEFAULT_OUTPUT_FORMAT;
  }
  return out;
}

export function readConfig(): ImageRouterConfig {
  let raw: Partial<ImageRouterConfig> = {};
  try {
    if (existsSync(CONFIG_PATH)) {
      const parsed = JSON.parse(readFileSync(CONFIG_PATH, "utf8"));
      if (parsed && typeof parsed === "object") raw = parsed as Partial<ImageRouterConfig>;
    }
  } catch {
    raw = {};
  }
  return normalize({ outputDir: DEFAULT_OUTPUT_DIR, outputFormat: DEFAULT_OUTPUT_FORMAT, ...raw });
}

export function writeConfig(patch: Partial<ImageRouterConfig>): ImageRouterConfig {
  const next = normalize({ ...readConfig(), ...patch });
  mkdirSync(dirname(CONFIG_PATH), { recursive: true });
  writeFileSync(CONFIG_PATH, JSON.stringify(next, null, 2) + "\n", { mode: 0o600 });
  try {
    chmodSync(CONFIG_PATH, 0o600);
  } catch {
    /* best effort */
  }
  return next;
}

/** Resolved config with the defaults filled in and the key present, or an error explaining what is missing. */
export function requireConfig(): { apiKey: string; model: string; outputDir: string; outputFormat: OutputFormat } {
  const cfg = readConfig();
  const missing: string[] = [];
  if (!cfg.apiKey) missing.push("API key");
  if (!cfg.model) missing.push("model");
  if (missing.length) {
    throw new Error(
      `ImageRouter is not configured (${missing.join(" and ")} missing). ` +
        `Run /imagerouter to set it up.`
    );
  }
  return {
    apiKey: cfg.apiKey!,
    model: cfg.model!,
    outputDir: cfg.outputDir!,
    outputFormat: cfg.outputFormat!,
  };
}

export function isConfigured(config: ImageRouterConfig): boolean {
  return Boolean(config.apiKey && config.model);
}

export function maskKey(key?: string): string {
  if (!key) return "not set";
  if (key.length <= 12) return `${key.slice(0, 2)}…${key.slice(-2)}`;
  return `${key.slice(0, 4)}…${key.slice(-4)}`;
}

export function statusText(): string {
  const cfg = readConfig();
  return (
    `ImageRouter — model: ${cfg.model ?? "not set"} · key: ${maskKey(cfg.apiKey)} · ` +
    `output: ${cfg.outputDir} (${cfg.outputFormat}) · config: ${CONFIG_PATH}`
  );
}
