import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export type VariableMap = Record<string, string>;

export function variablesFilePath(): string {
  if (process.env.PI_VARIABLES_FILE) return process.env.PI_VARIABLES_FILE;
  const agentDir = process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent");
  return join(agentDir, "variables.json");
}

export function volatileTimeEnabled(): boolean {
  return /^(1|true|yes|on)$/i.test(process.env.PI_VARIABLES_TIME ?? "");
}

export function loadProfile(path = variablesFilePath()): VariableMap {
  if (!existsSync(path)) return {};
  const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Variables file must contain a JSON object of primitive values.");
  }
  const result: VariableMap = {};
  for (const [key, value] of Object.entries(parsed)) {
    if (!/^\w+$/.test(key)) throw new Error(`Invalid variable name ${JSON.stringify(key)}; use letters, digits, and underscores.`);
    if (["string", "number", "boolean"].includes(typeof value)) result[key] = String(value);
    else if (value !== null && value !== undefined) throw new Error(`Variable ${key} must be a string, number, boolean, or null.`);
  }
  return result;
}

export function timeVariables(now = new Date(), timeZone?: string): VariableMap {
  const zone = timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone ?? "UTC";
  const format = (locale: string, options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat(locale, { timeZone: zone, ...options }).format(now);
  return {
    CURRENT_DATE: format("en-CA", { year: "numeric", month: "2-digit", day: "2-digit" }),
    CURRENT_TIME: format("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false }),
    CURRENT_WEEKDAY: format("en-GB", { weekday: "long" }),
    CURRENT_TIMEZONE: zone,
  };
}

export function collectVariables(now?: Date): VariableMap {
  return { ...loadProfile(), ...(volatileTimeEnabled() ? timeVariables(now) : {}) };
}

export function substituteVariables(text: string, variables: VariableMap): string {
  return text.replace(/\{\{(\w+)\}\}/g, (match, key: string) => key in variables ? variables[key] : match);
}
