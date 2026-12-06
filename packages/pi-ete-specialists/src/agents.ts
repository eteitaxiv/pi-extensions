/**
 * Specialist definition loading and validation.
 *
 * Definitions are Markdown files in the configured agents directory:
 *
 *   ---
 *   name: quill
 *   description: One-liner shown as the tool description.
 *   tools: read, write, web_search, web_fetch, todo
 *   model: provider/model-id          (optional; default: parent session model)
 *   thinking: high                    (optional; default: parent thinking level)
 *   outputMaxBytes: 20000             (optional; default: 16000)
 *   ---
 *   Full system prompt body...
 *
 * This module uses only Node built-ins so it can be unit-tested without the
 * Pi host. See src/command.ts for install and delete lifecycle.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

/** Environment override for the directory definitions are loaded from. */
export const AGENTS_DIR_ENV = "PI_SPECIALISTS_AGENTS_DIR";
/** Default cap on the child's final message, in bytes. */
export const DEFAULT_OUTPUT_MAX_BYTES = 16_000;
/** Specialist names: a letter, then letters, digits, underscores, or hyphens. No path separators. */
export const NAME_PATTERN = /^[a-z][a-z0-9_-]*$/i;

export type AgentDef = {
  name: string;
  label: string;
  description: string;
  systemPrompt: string;
  tools?: string[];
  model?: string;
  thinking?: string;
  outputMaxBytes: number;
  sourcePath: string;
};

/** The configured agents directory: PI_SPECIALISTS_AGENTS_DIR, else ~/.agents. */
export function resolveAgentsDir(env: Record<string, string | undefined> = process.env): string {
  const override = env[AGENTS_DIR_ENV]?.trim();
  return override ? path.resolve(override) : path.join(os.homedir(), ".agents");
}

/** Absolute path of `<dir>/<name>.md`, or undefined when the name is not a bare specialist name. */
export function specialistFilePath(dir: string, name: string): string | undefined {
  if (!NAME_PATTERN.test(name)) return undefined;
  const root = path.resolve(dir);
  const target = path.resolve(root, `${name}.md`);
  return path.dirname(target) === root ? target : undefined;
}

export function parseAgentFile(raw: string): { data: Record<string, string>; body: string } | undefined {
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!match) return undefined;
  const data: Record<string, string> = {};
  for (const line of match[1].split(/\r?\n/)) {
    const idx = line.indexOf(":");
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim();
    let value = line.slice(idx + 1).trim();
    if ((value.startsWith(`"`) && value.endsWith(`"`)) || (value.startsWith(`'`) && value.endsWith(`'`))) {
      value = value.slice(1, -1);
    }
    if (key) data[key] = value;
  }
  const body = raw.slice(match[0].length).trim();
  return body ? { data, body } : undefined;
}

export function parseToolList(value: string | undefined): string[] | undefined {
  if (!value) return undefined;
  const tools = value.split(",").map((tool) => tool.trim()).filter(Boolean);
  return tools.length ? tools : undefined;
}

export function parseOutputLimit(value: string | undefined): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 512) return DEFAULT_OUTPUT_MAX_BYTES;
  return Math.floor(parsed);
}

/** Loads every valid `*.md` definition in `dir`, in file-name order. Invalid files are skipped and reported via `warn`. */
export function loadAgents(dir: string, warn: (message: string) => void = console.warn): AgentDef[] {
  const root = path.resolve(dir);
  let entries: string[];
  try {
    entries = fs.readdirSync(root);
  } catch {
    return [];
  }
  const agents: AgentDef[] = [];
  const seen = new Set<string>();
  for (const entry of entries.sort()) {
    if (!entry.endsWith(".md")) continue;
    const sourcePath = path.join(root, entry);
    let raw: string;
    try {
      raw = fs.readFileSync(sourcePath, "utf8");
    } catch {
      continue;
    }
    const parsed = parseAgentFile(raw);
    if (!parsed) {
      warn(`[pi-ete-specialists] ${sourcePath}: missing frontmatter or empty prompt body; skipped`);
      continue;
    }
    const name = (parsed.data.name ?? entry.replace(/\.md$/, "")).trim();
    const description = parsed.data.description?.trim();
    if (!NAME_PATTERN.test(name)) {
      warn(`[pi-ete-specialists] ${sourcePath}: invalid agent name '${name}'; skipped`);
      continue;
    }
    if (!description) {
      warn(`[pi-ete-specialists] ${sourcePath}: missing frontmatter description; skipped`);
      continue;
    }
    if (seen.has(name)) {
      warn(`[pi-ete-specialists] ${sourcePath}: duplicate agent name '${name}'; skipped`);
      continue;
    }
    seen.add(name);
    agents.push({
      name,
      label: name.charAt(0).toUpperCase() + name.slice(1),
      description,
      systemPrompt: parsed.body,
      tools: parseToolList(parsed.data.tools),
      model: parsed.data.model?.trim() || undefined,
      thinking: parsed.data.thinking?.trim() || undefined,
      outputMaxBytes: parseOutputLimit(parsed.data.outputMaxBytes),
      sourcePath,
    });
  }
  return agents;
}
