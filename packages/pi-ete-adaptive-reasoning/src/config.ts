/**
 * Persistent configuration for pi-adaptive-reasoning.
 *
 * The code defaults are deliberately inert (disabled, current pi chat model).
 * Jev is not a built-in default: it can be selected as a decision model in the
 * saved configuration, just like any other registered classifier.
 */

import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { ThinkingLevel } from "@earendil-works/pi-agent-core";

export const THINKING_LEVELS: readonly ThinkingLevel[] = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
export type Scope = "first" | "all";
export type DecisionSourceType = "current" | "classifier" | "chat";

export interface DecisionSource {
  type: DecisionSourceType;
  /** Required for classifier and fixed chat sources. */
  provider?: string;
  /** Required for classifier and fixed chat sources. */
  model?: string;
  /** Optional request-time override; pi's configured credential is used otherwise. */
  apiKey?: string;
  /** Optional request-time endpoint override; the model's endpoint is used otherwise. */
  baseUrl?: string;
}

export interface AdaptiveReasoningConfig {
  version: 1;
  enabled: boolean;
  scope: Scope;
  targetLevels: ThinkingLevel[];
  protectedLevels: ThinkingLevel[];
  source: DecisionSource;
  /** Reasoning used for the small decision call when the source is a chat model. */
  chatReasoning: ThinkingLevel;
  timeoutMs: number;
  maxPromptChars: number;
}

export function defaultConfig(): AdaptiveReasoningConfig {
  return {
    version: 1,
    enabled: false,
    scope: "first",
    targetLevels: ["low", "high"],
    protectedLevels: ["off", "xhigh", "max"],
    source: { type: "current" },
    chatReasoning: "low",
    timeoutMs: 15_000,
    maxPromptChars: 16_000,
  };
}

export function getConfigPath(): string {
  if (process.env.PI_ADAPTIVE_REASONING_CONFIG) return process.env.PI_ADAPTIVE_REASONING_CONFIG;
  const agentDir = process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent");
  return join(agentDir, "pi-adaptive-reasoning.json");
}

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

export function normalizeLevel(value: string): ThinkingLevel | undefined {
  const normalized = value.trim().toLowerCase() === "none" ? "off" : value.trim().toLowerCase();
  return (THINKING_LEVELS as readonly string[]).includes(normalized) ? (normalized as ThinkingLevel) : undefined;
}

export function parseLevelList(text: string): ThinkingLevel[] {
  const result: ThinkingLevel[] = [];
  for (const part of text.split(/[\s,]+/).filter(Boolean)) {
    const level = normalizeLevel(part);
    if (!level) throw new Error(`Unknown thinking level "${part}". Use ${THINKING_LEVELS.join(", ")} (none = off).`);
    if (!result.includes(level)) result.push(level);
  }
  return result;
}

function normalizeLevelList(value: unknown, fallback: ThinkingLevel[]): ThinkingLevel[] {
  if (!Array.isArray(value)) return [...fallback];
  const result: ThinkingLevel[] = [];
  for (const item of value) {
    if (typeof item !== "string") continue;
    const level = normalizeLevel(item);
    if (level && !result.includes(level)) result.push(level);
  }
  return result;
}

function normalizeSource(value: unknown, fallback: DecisionSource): DecisionSource {
  if (!value || typeof value !== "object") return { ...fallback };
  const raw = value as Record<string, unknown>;
  const type = raw.type === "classifier" || raw.type === "chat" || raw.type === "current" ? raw.type : fallback.type;
  return {
    type,
    provider: stringValue(raw.provider),
    model: stringValue(raw.model),
    apiKey: stringValue(raw.apiKey),
    baseUrl: stringValue(raw.baseUrl)?.replace(/\/+$/, ""),
  };
}

function normalize(raw: Partial<AdaptiveReasoningConfig>): AdaptiveReasoningConfig {
  const defaults = defaultConfig();
  return {
    version: 1,
    enabled: typeof raw.enabled === "boolean" ? raw.enabled : defaults.enabled,
    scope: raw.scope === "all" ? "all" : "first",
    targetLevels: normalizeLevelList(raw.targetLevels, defaults.targetLevels),
    protectedLevels: normalizeLevelList(raw.protectedLevels, defaults.protectedLevels),
    source: normalizeSource(raw.source, defaults.source),
    chatReasoning: typeof raw.chatReasoning === "string" ? normalizeLevel(raw.chatReasoning) ?? defaults.chatReasoning : defaults.chatReasoning,
    timeoutMs: typeof raw.timeoutMs === "number" && Number.isFinite(raw.timeoutMs) ? Math.round(raw.timeoutMs) : defaults.timeoutMs,
    maxPromptChars:
      typeof raw.maxPromptChars === "number" && Number.isFinite(raw.maxPromptChars) ? Math.round(raw.maxPromptChars) : defaults.maxPromptChars,
  };
}

export function readConfig(): AdaptiveReasoningConfig {
  const path = getConfigPath();
  if (!existsSync(path)) return defaultConfig();
  const parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Configuration must be a JSON object.");
  return normalize(parsed as Partial<AdaptiveReasoningConfig>);
}

export function writeConfig(patch: Partial<AdaptiveReasoningConfig>): AdaptiveReasoningConfig {
  const next = normalize({ ...readConfig(), ...patch });
  const path = getConfigPath();
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
  try {
    chmodSync(path, 0o600);
  } catch {
    // Best effort on filesystems without POSIX modes.
  }
  return next;
}

export function validateBaseUrl(value: string): string | undefined {
  try {
    const url = new URL(value);
    if (url.protocol !== "http:" && url.protocol !== "https:") return "Base URL must use http or https.";
    return undefined;
  } catch {
    return "Base URL must be a valid absolute URL.";
  }
}

export function validateConfig(config: AdaptiveReasoningConfig): string[] {
  const errors: string[] = [];
  if (config.targetLevels.length === 0) errors.push("Choose at least one target reasoning level.");
  const overlap = config.targetLevels.filter((level) => config.protectedLevels.includes(level));
  if (overlap.length) {
    errors.push(`Target and protected levels overlap: ${overlap.join(", ")}. A level must be in at most one list.`);
  }
  if (config.source.type !== "current" && (!config.source.provider || !config.source.model)) {
    errors.push("The selected decision source needs both provider and model.");
  }
  if (config.source.baseUrl) {
    const error = validateBaseUrl(config.source.baseUrl);
    if (error) errors.push(error);
  }
  if (config.timeoutMs < 100 || config.timeoutMs > 120_000) errors.push("Timeout must be between 100 and 120000 ms.");
  if (config.maxPromptChars < 1_000 || config.maxPromptChars > 100_000) {
    errors.push("Prompt limit must be between 1000 and 100000 characters.");
  }
  return errors;
}

export function sourceLabel(source: DecisionSource): string {
  if (source.type === "current") return "current pi chat model";
  return `${source.type === "classifier" ? "decision" : "chat"} ${source.provider}/${source.model}`;
}

export function maskKey(key?: string): string {
  if (!key) return "not set (use pi credentials)";
  if (key.length <= 10) return `${key.slice(0, 2)}…${key.slice(-2)}`;
  return `${key.slice(0, 4)}…${key.slice(-4)}`;
}
