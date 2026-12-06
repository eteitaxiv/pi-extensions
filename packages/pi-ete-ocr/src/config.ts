/**
 * Configuration state with file persistence (~/.pi/ocr-config.json).
 */

import { readFileSync, writeFileSync, chmodSync, existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export interface OcrConfig {
  /** Mistral API key. Falls back to MISTRAL_API_KEY env var when absent. */
  mistralApiKey?: string;
  /** Mistral OCR model id. */
  mistralModel: string;
  /** Tika server base URL. */
  tikaUrl: string;
  /** Max characters of extracted text returned in tool content. */
  maxOutputChars: number;
}

const CONFIG_PATH = process.env.PI_OCR_CONFIG ??
  (process.env.PI_CODING_AGENT_DIR
    ? join(process.env.PI_CODING_AGENT_DIR, "ocr-config.json")
    : join(homedir(), ".pi", "ocr-config.json"));

const DEFAULTS: OcrConfig = {
  mistralModel: "mistral-ocr-4-1",
  tikaUrl: "http://127.0.0.1:9998",
  maxOutputChars: 24000,
};

let current: OcrConfig | null = null;

export function loadConfig(): OcrConfig {
  if (current) return current;
  try {
    if (existsSync(CONFIG_PATH)) {
      const raw = JSON.parse(readFileSync(CONFIG_PATH, "utf-8"));
      current = { ...DEFAULTS, ...raw };
    } else {
      current = { ...DEFAULTS };
    }
  } catch {
    current = { ...DEFAULTS };
  }
  return current ?? { ...DEFAULTS };
}

export function getConfig(): OcrConfig {
  return loadConfig();
}

export function updateConfig(patch: Partial<OcrConfig>): OcrConfig {
  current = { ...getConfig(), ...patch };
  mkdirSync(dirname(CONFIG_PATH), { recursive: true, mode: 0o700 });
  writeFileSync(CONFIG_PATH, JSON.stringify(current, null, 2) + "\n", {
    mode: 0o600,
  });
  try {
    chmodSync(CONFIG_PATH, 0o600);
  } catch {
    /* best effort */
  }
  return current;
}

/** Effective Mistral API key (config value or env override). */
export function mistralApiKey(): string | undefined {
  return process.env.MISTRAL_API_KEY || getConfig().mistralApiKey;
}

export function configPath(): string {
  return CONFIG_PATH;
}
