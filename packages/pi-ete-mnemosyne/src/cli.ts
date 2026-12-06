import { spawn } from "node:child_process";

export const DEFAULT_TIMEOUT_MS = 120_000;
export const SLEEP_TIMEOUT_MS = 600_000;

export function cliPath(): string {
  return process.env.MNEMOSYNE_CLI?.trim() || "mnemosyne";
}

export function runMnemosyne(command: string, args: string[], timeoutMs = DEFAULT_TIMEOUT_MS): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(cliPath(), [command, ...args], {
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, MNEMOSYNE_RECALL_CONTENT_CAP: process.env.MNEMOSYNE_RECALL_CONTENT_CAP ?? "10000" },
    });
    let stdout = "";
    let stderr = "";
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill("SIGKILL");
      reject(new Error(`mnemosyne ${command} timed out after ${timeoutMs / 1000}s`));
    }, timeoutMs);
    child.stdout.on("data", (data: Buffer) => { stdout += data.toString(); });
    child.stderr.on("data", (data: Buffer) => { stderr += data.toString(); });
    child.on("error", (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(`Failed to run ${cliPath()}: ${error.message}\nInstall mnemosyne-memory or set MNEMOSYNE_CLI to its executable.`));
    });
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code !== 0) reject(new Error(stderr.trim() || `mnemosyne exited with code ${code}`));
      else resolve(stdout.trim());
    });
  });
}

export function storeArgs(content: string, source = "pi", importance?: number): string[] {
  const args = [content, source];
  if (importance !== undefined) args.push(String(importance));
  return args;
}

export function recallArgs(query: string, topK?: number, explain = false): string[] {
  const args = [query];
  if (topK !== undefined) args.push(String(topK));
  args.push("--json");
  if (explain) args.push("--explain");
  return args;
}

export interface RecallResult {
  id?: string;
  content?: string;
  score?: number;
  timestamp?: string;
  tier?: string;
  scope?: string;
  importance?: number;
  source?: string;
  entity_match?: boolean;
}

export function formatRecallJson(output: string): string {
  let payload: { query?: string; results?: RecallResult[] };
  try { payload = JSON.parse(output); } catch { return output; }
  const results = Array.isArray(payload.results) ? payload.results : [];
  const lines = [`Results for: ${payload.query ?? ""}`];
  if (!results.length) return `${lines[0]}\n\nNo results.`;
  for (const result of results) {
    lines.push("", `  ID: ${result.id ?? "?"}`, `  Content: ${result.content ?? ""}`, `  Score: ${typeof result.score === "number" ? result.score.toFixed(3) : "0.000"}`);
    const meta: string[] = [];
    if (result.timestamp) meta.push(`timestamp: ${result.timestamp}`);
    if (result.tier) meta.push(`tier: ${result.tier}`);
    if (result.scope) meta.push(`scope: ${result.scope}`);
    if (typeof result.importance === "number") meta.push(`importance: ${result.importance}`);
    if (result.source) meta.push(`source: ${result.source}`);
    if (meta.length) lines.push(`  Meta: ${meta.join(", ")}`);
    if (result.entity_match) lines.push("  [entity match]");
  }
  return lines.join("\n");
}

export function prettyJson(output: string): string {
  try { return JSON.stringify(JSON.parse(output), null, 2); } catch { return output; }
}
