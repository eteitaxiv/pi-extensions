/**
 * Headless child protocol helpers that need no Pi runtime imports: the
 * argument list built from a definition, the reducer for the child's
 * `--mode json` event stream, usage accounting, and the pinned task
 * rendering. Process spawning lives in src/run.ts.
 */
import type { Usage } from "@earendil-works/pi-ai";

import type { AgentDef } from "./agents.ts";

/** Removed from the inherited tool set when an agent defines no allowlist. */
export const FALLBACK_EXCLUDED_TOOLS = ["subagent", "compress"];

export type ChildState = {
  output: string;
  model?: string;
  stopReason?: string;
  errorMessage?: string;
  usage: Usage;
};

export type DispatchDefaults = {
  model?: string;
  thinking?: string;
  tools?: string[];
};

export type RunResult = ChildState & {
  exitCode: number;
  stderr: string;
};

export const emptyUsage = (): Usage => ({
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
});

const asObject = (value: unknown, label: string): Record<string, unknown> => {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${label} must be an object`);
  return value as Record<string, unknown>;
};

const textContent = (content: unknown): string => {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.flatMap((part) => {
    const item = part as { type?: unknown; text?: unknown };
    return item.type === "text" && typeof item.text === "string" ? [item.text] : [];
  }).join("\n");
};

const number = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) ? value : 0);

export function addUsage(target: Usage, value: unknown): void {
  if (!value || typeof value !== "object" || Array.isArray(value)) return;
  const usage = value as Record<string, unknown>;
  const cost =
    usage.cost && typeof usage.cost === "object" && !Array.isArray(usage.cost)
      ? (usage.cost as Record<string, unknown>)
      : {};
  target.input += number(usage.input);
  target.output += number(usage.output);
  target.cacheRead += number(usage.cacheRead);
  target.cacheWrite += number(usage.cacheWrite);
  target.totalTokens += number(usage.totalTokens);
  target.cost.input += number(cost.input);
  target.cost.output += number(cost.output);
  target.cost.cacheRead += number(cost.cacheRead);
  target.cost.cacheWrite += number(cost.cacheWrite);
  target.cost.total += number(cost.total);
  if (usage.cacheWrite1h !== undefined) target.cacheWrite1h = (target.cacheWrite1h ?? 0) + number(usage.cacheWrite1h);
  if (usage.reasoning !== undefined) target.reasoning = (target.reasoning ?? 0) + number(usage.reasoning);
}

export function buildChildArgs(agent: AgentDef, defaults: DispatchDefaults): string[] {
  const args = [
    "--mode", "json", "-p", "--no-session", "--no-skills", "--no-prompt-templates", "--no-context-files",
    // Since Pi 1.0.4, --tools allowlists keep MCP tools unless entries start with
    // mcp__ — without this, any globally configured MCP server would leak into
    // every specialist child despite its tool allowlist.
    "--no-mcp",
  ];
  const tools = agent.tools
  ?? defaults.tools?.filter((tool) => !FALLBACK_EXCLUDED_TOOLS.includes(tool) && tool !== agent.name);
  if (tools !== undefined) {
    if (tools.length) args.push("--tools", tools.join(","));
    else args.push("--no-tools");
  }
  const model = agent.model ?? defaults.model;
  if (model) args.push("--model", model);
  const thinking = agent.thinking ?? defaults.thinking;
  if (thinking) args.push("--thinking", thinking);
  // The agent's system prompt is fixed per agent, so it stays cache-stable
  // across calls; the task itself travels on stdin, after the prompt.
  args.push("--system-prompt", agent.systemPrompt);
  return args;
}

export function reduceJsonLine(state: ChildState, line: string): void {
  let event: Record<string, unknown>;
  try {
    event = asObject(JSON.parse(line), "child event");
  } catch (error) {
    throw new Error(`invalid child JSONL: ${error instanceof Error ? error.message : String(error)}`);
  }

  if (event.type === "message_start") {
    const message = asObject(event.message, "child message");
    if (message.role === "assistant") {
      state.output = "";
      state.stopReason = undefined;
      state.errorMessage = undefined;
    }
    return;
  }

  if (event.type === "message_update") {
    const update = asObject(event.assistantMessageEvent, "child message update");
    if (update.type === "text_delta" && typeof update.delta === "string") state.output += update.delta;
    return;
  }

  if (event.type !== "message_end") return;
  const message = asObject(event.message, "child message");
  if (message.role === "assistant") {
    state.output = textContent(message.content);
    if (typeof message.model === "string") state.model = message.model;
    if (typeof message.stopReason === "string") state.stopReason = message.stopReason;
    if (typeof message.errorMessage === "string") state.errorMessage = message.errorMessage;
  }
  if (message.role !== "assistant" && message.role !== "toolResult") return;
  addUsage(state.usage, message.usage);
}

/** Wraps the label and task to the renderer width so long briefs do not break the layout. */
export function renderPinnedTask(label: string, width: number, task: string): string[] {
  if (width <= 0) return [];
  return [`${label}${task ? `\nTask: ${task}` : ""}`].flatMap((text) =>
    text.split("\n").flatMap((line) => {
      const chunks: string[] = [];
      for (let start = 0; start < line.length; start += width) chunks.push(line.slice(start, start + width));
      return chunks.length ? chunks : [""];
    }),
  );
}
