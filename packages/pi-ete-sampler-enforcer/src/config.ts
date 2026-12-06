import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export interface SamplerConfig {
  topP: number;
  temperature: number;
}

export const DEFAULT_CONFIG: SamplerConfig = { topP: 0.95, temperature: 0.8 };
export const clamp01 = (value: number) => Math.min(1, Math.max(0, value));

export function samplerConfigPath(): string {
  if (process.env.PI_SAMPLER_ENFORCER_CONFIG) return process.env.PI_SAMPLER_ENFORCER_CONFIG;
  const agentDir = process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent");
  return join(agentDir, "sampler-enforcer.json");
}

export function normalizeConfig(value: unknown): SamplerConfig {
  const raw = value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
  return {
    topP: typeof raw.topP === "number" && Number.isFinite(raw.topP) ? clamp01(raw.topP) : DEFAULT_CONFIG.topP,
    temperature: typeof raw.temperature === "number" && Number.isFinite(raw.temperature) ? clamp01(raw.temperature) : DEFAULT_CONFIG.temperature,
  };
}

export function loadConfig(path = samplerConfigPath()): SamplerConfig {
  if (!existsSync(path)) return { ...DEFAULT_CONFIG };
  try {
    return normalizeConfig(JSON.parse(readFileSync(path, "utf8")));
  } catch {
    return { ...DEFAULT_CONFIG };
  }
}

export function saveConfig(config: SamplerConfig, path = samplerConfigPath()): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path, `${JSON.stringify(normalizeConfig(config), null, 2)}\n`, { mode: 0o600 });
  try { chmodSync(path, 0o600); } catch { /* best effort on non-POSIX filesystems */ }
}
