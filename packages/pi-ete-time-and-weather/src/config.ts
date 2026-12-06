import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export interface TimeWeatherConfig { defaultLocation?: string }

export function configPath(): string {
  if (process.env.PI_TIME_AND_WEATHER_CONFIG) return process.env.PI_TIME_AND_WEATHER_CONFIG;
  const agentDir = process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent");
  return join(agentDir, "time-and-weather.json");
}

export function readConfig(): TimeWeatherConfig {
  const path = configPath();
  if (!existsSync(path)) return {};
  const parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Time-and-weather configuration must be a JSON object.");
  const location = (parsed as Record<string, unknown>).defaultLocation;
  return typeof location === "string" && location.trim() ? { defaultLocation: location.trim() } : {};
}

export function writeConfig(config: TimeWeatherConfig): TimeWeatherConfig {
  const path = configPath();
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  try { chmodSync(path, 0o600); } catch { /* best effort */ }
  return config;
}

export function normalizeLocation(value: string): string {
  const trimmed = value.trim();
  const match = trimmed.match(/^([\p{L}\p{M} .'-]+),\s*([A-Za-z]{2})$/u);
  if (!match) throw new Error("Use 'City,CountryCode' format, for example 'Berlin,DE' or 'New York,US'.");
  return `${match[1].trim().replace(/\s+/g, " ")},${match[2].toUpperCase()}`;
}
