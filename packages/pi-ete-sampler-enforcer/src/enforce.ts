import type { SamplerConfig } from "./config.ts";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Rewrite supported OpenAI/Anthropic request shapes; leave unknown payloads untouched. */
export function enforceSamplers(payload: unknown, config: SamplerConfig): { payload: unknown; touched: boolean } {
  if (!isRecord(payload)) return { payload, touched: false };
  const inner = isRecord(payload.body) ? payload.body : undefined;
  let touched = false;
  for (const target of inner ? [payload, inner] : [payload]) {
    if (target.top_p !== undefined || target.temperature !== undefined || "messages" in target || "input" in target) {
      target.top_p = config.topP;
      target.temperature = config.temperature;
      touched = true;
    }
  }
  return { payload, touched };
}

export type SamplerParseResult =
  | { ok: true; patch: Partial<SamplerConfig>; reset?: boolean }
  | { ok: false; error: string };

export function parseSamplerArgs(args: string): SamplerParseResult {
  const trimmed = args.trim();
  if (!trimmed) return { ok: true, patch: {} };
  if (trimmed === "reset") return { ok: true, patch: {}, reset: true };
  const tokens = trimmed.split(/\s+/);
  if (tokens.length % 2) return { ok: false, error: `Missing value for "${tokens.at(-1)}"` };
  const patch: Partial<SamplerConfig> = {};
  for (let index = 0; index < tokens.length; index += 2) {
    const key = tokens[index].toLowerCase();
    const value = Number(tokens[index + 1]);
    if (!Number.isFinite(value)) return { ok: false, error: `"${tokens[index + 1]}" is not a number` };
    if (["top-p", "top_p", "topp"].includes(key)) patch.topP = Math.min(1, Math.max(0, value));
    else if (["temp", "temperature"].includes(key)) patch.temperature = Math.min(1, Math.max(0, value));
    else return { ok: false, error: `Unknown option "${key}" (use top-p or temp)` };
  }
  return { ok: true, patch };
}
