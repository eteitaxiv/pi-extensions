/**
 * Settings for pi-ete-titles.
 *
 * Two layers:
 * - A global config file (`~/.pi/agent/titles.json`, or `PI_TITLES_CONFIG`)
 *   holding the default auto-title behaviour and the title model.
 * - An optional per-session override persisted as a custom entry in the
 *   session file itself, so it follows the session across hosts and forks.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export interface TitlesConfig {
  /** Generate a title automatically once a session has content and no name. */
  auto: boolean;
  /**
   * Model used for title generation as "provider/model-id", or null to use
   * the session's current model. Title generation is a classification task;
   * a cheap model is usually enough.
   */
  model: string | null;
}

export const DEFAULT_CONFIG: TitlesConfig = { auto: true, model: null };

/** Custom entry type used for the per-session auto-title override. */
export const SESSION_OVERRIDE_TYPE = "pi-ete-titles";

export interface SessionOverride {
  /** When absent, the global default applies. */
  auto?: boolean;
}

export function configFilePath(explicit?: string): string {
  if (explicit) return explicit;
  if (process.env.PI_TITLES_CONFIG) return process.env.PI_TITLES_CONFIG;
  const agentDir = process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent");
  return join(agentDir, "titles.json");
}

/** Validate a "provider/model-id" string; returns the error message when invalid. */
export function validateModelRef(value: string): string | undefined {
  const parts = value.split("/");
  if (parts.length !== 2 || !parts[0].trim() || !parts[1].trim()) {
    return `Model must look like "provider/model-id" (e.g. "openai/gpt-5-nano"), got "${value}"`;
  }
  return undefined;
}

export function readConfig(path?: string): TitlesConfig {
  const file = configFilePath(path);
  if (!existsSync(file)) return { ...DEFAULT_CONFIG };
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return { ...DEFAULT_CONFIG };
  }
  if (typeof parsed !== "object" || parsed === null) return { ...DEFAULT_CONFIG };
  const raw = parsed as Record<string, unknown>;
  const config: TitlesConfig = {
    auto: typeof raw.auto === "boolean" ? raw.auto : DEFAULT_CONFIG.auto,
    model:
      typeof raw.model === "string" && raw.model.trim() && !validateModelRef(raw.model.trim())
        ? raw.model.trim()
        : null,
  };
  return config;
}

/** Write via a temp file + rename so a crash never truncates the config. */
export function writeConfig(config: TitlesConfig, path?: string): string {
  const file = configFilePath(path);
  mkdirSync(dirname(file), { recursive: true });
  const temp = `${file}.tmp-${process.pid}-${Date.now()}`;
  writeFileSync(temp, `${JSON.stringify(config, null, 2)}\n`);
  renameSync(temp, file);
  return file;
}

/**
 * Walk the active branch (leaf to root) and return the newest
 * pi-ete-titles custom entry's data, so overrides follow forks correctly.
 */
export function readSessionOverride(
  entries: ReadonlyArray<{ id: string; parentId?: string | null; type: string; customType?: string; data?: unknown }>,
  leafId?: string | null,
): SessionOverride | undefined {
  if (!entries.length) return undefined;
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  let current = leafId ? byId.get(leafId) : entries[entries.length - 1];
  if (!current) current = entries[entries.length - 1];
  while (current) {
    if (
      current.type === "custom" &&
      current.customType === SESSION_OVERRIDE_TYPE &&
      typeof current.data === "object" &&
      current.data !== null
    ) {
      const data = current.data as SessionOverride;
      return typeof data.auto === "boolean" ? { auto: data.auto } : {};
    }
    current = current.parentId ? byId.get(current.parentId) : undefined;
  }
  return undefined;
}

/** The effective auto-title setting for a session. */
export function effectiveAuto(config: TitlesConfig, override: SessionOverride | undefined): boolean {
  return override?.auto ?? config.auto;
}
