/**
 * pi-adaptive-reasoning
 *
 * Classifies a user prompt before the agent run and selects an appropriate pi
 * thinking level. No tools and no system-prompt additions: the extension adds
 * no recurring tokens to the main model's context.
 */

import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import type { ExtensionAPI, ExtensionCommandContext, ExtensionContext } from "@earendil-works/pi-coding-agent";
import {
  THINKING_LEVELS,
  getConfigPath,
  maskKey,
  parseLevelList,
  readConfig,
  sourceLabel,
  validateBaseUrl,
  validateConfig,
  writeConfig,
  type AdaptiveReasoningConfig,
  type DecisionSource,
} from "./src/config.ts";
import { decideReasoning } from "./src/decision.ts";

const STATUS_KEY = "adaptive-reasoning";
const USAGE =
  "/adaptive-reasoning [status | enable | disable | scope first|all | " +
  "source current | source classifier <provider/model> | source chat <provider/model> | " +
  "targets <levels> | protect <levels> | api-key <key|clear> | base-url <url|clear> | " +
  "chat-reasoning <level> | timeout <ms> | test [prompt]]";

export type BypassReason = "disabled" | "not-first" | "protected";

/** Pure gate, exported for focused tests. Configuration validation happens separately. */
export function bypassReason(
  config: AdaptiveReasoningConfig,
  currentLevel: ThinkingLevel,
  previousUserMessages: number,
): BypassReason | undefined {
  if (!config.enabled) return "disabled";
  if (config.scope === "first" && previousUserMessages > 0) return "not-first";
  if (config.protectedLevels.includes(currentLevel)) return "protected";
  return undefined;
}

function previousUserMessageCount(ctx: ExtensionContext): number {
  return ctx.sessionManager
    .getBranch()
    .filter((entry) => entry.type === "message" && entry.message.role === "user").length;
}

function modelKey(model: ExtensionContext["model"]): string {
  return model ? `${model.provider}/${model.id}` : "none";
}

function setStatus(ctx: ExtensionContext, text?: string): void {
  if (ctx.hasUI) ctx.ui.setStatus(STATUS_KEY, text);
}

function report(ctx: ExtensionCommandContext, text: string, kind: "info" | "warning" | "error" = "info"): void {
  if (ctx.hasUI) ctx.ui.notify(text, kind);
  else process.stderr.write(`${text}\n`);
}

function statusText(config: AdaptiveReasoningConfig, currentLevel?: ThinkingLevel): string {
  return [
    "Adaptive reasoning",
    `  Enabled: ${config.enabled ? "yes" : "no"}`,
    `  Scope: ${config.scope === "first" ? "first user message of each chat" : "every user message"}`,
    `  Decision source: ${sourceLabel(config.source)}`,
    `  Automatic choices: ${config.targetLevels.join(", ")}`,
    `  Protected current levels: ${config.protectedLevels.length ? config.protectedLevels.join(", ") : "(none)"}`,
    `  Chat decision reasoning: ${config.chatReasoning}`,
    `  Decision timeout: ${config.timeoutMs} ms`,
    `  API key override: ${maskKey(config.source.apiKey)}`,
    `  Base URL override: ${config.source.baseUrl ?? "not set (use model endpoint)"}`,
    ...(currentLevel ? [`  Current session reasoning: ${currentLevel}`] : []),
    `  Config: ${getConfigPath()}`,
  ].join("\n");
}

function readValidConfig(): AdaptiveReasoningConfig {
  const config = readConfig();
  const errors = validateConfig(config);
  if (errors.length) throw new Error(errors.join(" "));
  return config;
}

function parseModelReference(value: string): { provider: string; model: string } {
  const trimmed = value.trim();
  const slash = trimmed.indexOf("/");
  if (slash <= 0 || slash === trimmed.length - 1) throw new Error("Use provider/model (the model id itself may contain slashes).");
  return { provider: trimmed.slice(0, slash), model: trimmed.slice(slash + 1) };
}

function sourceWithIdentity(
  previous: DecisionSource,
  type: DecisionSource["type"],
  provider?: string,
  model?: string,
): DecisionSource {
  const same = previous.type === type && previous.provider === provider && previous.model === model;
  return {
    type,
    provider,
    model,
    ...(same ? { apiKey: previous.apiKey, baseUrl: previous.baseUrl } : {}),
  };
}

async function runTest(ctx: ExtensionCommandContext, prompt: string): Promise<void> {
  let config: AdaptiveReasoningConfig;
  try {
    config = readValidConfig();
  } catch (error) {
    return report(ctx, `Configuration error: ${error instanceof Error ? error.message : String(error)}`, "error");
  }
  report(ctx, `Testing ${sourceLabel(config.source)}; reasoning will not be changed…`);
  const result = await decideReasoning(ctx, config, {
    prompt,
    imageCount: 0,
    hasPriorConversation: previousUserMessageCount(ctx) > 0,
  });
  if (!result.ok) return report(ctx, `Decision failed: ${result.error}. Your reasoning was not changed.`, "error");
  const confidence = result.confidence === undefined ? "" : ` (${Math.round(result.confidence * 100)}% probability)`;
  report(ctx, `Decision: ${result.level}${confidence} via ${result.source}. Your reasoning was not changed.`);
}

export default function adaptiveReasoningExtension(pi: ExtensionAPI) {
  pi.on("before_agent_start", async (event, ctx) => {
    // Only real user prompts. Automatic retries, compaction and custom runs are excluded.
    if (event.messageType !== "user") return;

    let config: AdaptiveReasoningConfig;
    try {
      config = readValidConfig();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setStatus(ctx, "adaptive: configuration error");
      if (ctx.hasUI) ctx.ui.notify(`Adaptive reasoning is bypassed: ${message}`, "error");
      return;
    }

    const previousUsers = previousUserMessageCount(ctx);
    const initialLevel = pi.getThinkingLevel();
    const bypass = bypassReason(config, initialLevel, previousUsers);
    if (bypass === "disabled") return setStatus(ctx, undefined);
    if (bypass === "not-first") return setStatus(ctx, "adaptive: first-only");
    if (bypass === "protected") return setStatus(ctx, `adaptive: protected (${initialLevel})`);
    // Print/RPC runs can omit images even though the event type declares an array.
    const imageCount = event.images?.length ?? 0;
    if (!event.prompt.trim() && imageCount === 0) return setStatus(ctx, "adaptive: empty prompt");

    const initialModel = modelKey(ctx.model);
    setStatus(ctx, "adaptive: deciding…");
    const result = await decideReasoning(ctx, config, {
      prompt: event.prompt,
      imageCount,
      hasPriorConversation: previousUsers > 0,
    });
    if (!result.ok) {
      setStatus(ctx, `adaptive: unchanged (${initialLevel})`);
      if (ctx.hasUI) ctx.ui.notify(`Adaptive reasoning failed; keeping ${initialLevel}: ${result.error}`, "warning");
      return;
    }

    // A newer explicit user choice always wins over an in-flight automatic decision.
    if (pi.getThinkingLevel() !== initialLevel || modelKey(ctx.model) !== initialModel) {
      return setStatus(ctx, "adaptive: skipped (manual change)");
    }

    pi.setThinkingLevel(result.level);
    const effective = pi.getThinkingLevel();
    const confidence = result.confidence === undefined ? "" : ` · ${Math.round(result.confidence * 100)}%`;
    setStatus(ctx, `adaptive: ${initialLevel} → ${effective}${confidence}`);
  });

  pi.registerCommand("adaptive-reasoning", {
    description: "Configure automatic per-prompt reasoning levels (settings, API/model, protected levels, test)",
    getArgumentCompletions: (rawPrefix) => {
      const parts = rawPrefix.trim().split(/\s+/).filter(Boolean);
      const candidates = (values: string[]) => {
        const prefix = parts.at(-1) ?? "";
        return values.filter((value) => value.startsWith(prefix)).map((value) => ({ value, label: value }));
      };
      if (parts.length <= 1 && !rawPrefix.endsWith(" ")) {
        return candidates(["status", "enable", "disable", "scope", "source", "targets", "protect", "api-key", "base-url", "chat-reasoning", "timeout", "test"]);
      }
      if (parts[0] === "scope") return candidates(["first", "all"]);
      if (parts[0] === "source" && parts.length <= 2) return candidates(["current", "classifier", "chat"]);
      if (parts[0] === "chat-reasoning") return candidates([...THINKING_LEVELS]);
      if (parts[0] === "api-key" || parts[0] === "base-url") return candidates(["clear"]);
      return null;
    },
    handler: async (args, ctx) => {
      const trimmed = args.trim();
      const sub = trimmed.split(/\s+/)[0] ?? "";
      const rest = trimmed.slice(sub.length).trim();

      try {
        if (sub === "status") return report(ctx, statusText(readConfig(), pi.getThinkingLevel()));
        if (sub === "enable" || sub === "disable") {
          const config = writeConfig({ enabled: sub === "enable" });
          return report(ctx, `Adaptive reasoning ${config.enabled ? "enabled" : "disabled"}.\n${statusText(config, pi.getThinkingLevel())}`);
        }
        if (sub === "scope") {
          if (rest !== "first" && rest !== "all") return report(ctx, "Usage: /adaptive-reasoning scope first|all", "warning");
          const config = writeConfig({ scope: rest });
          return report(ctx, `Scope set to ${rest === "first" ? "first user message of each chat" : "every user message"}.`);
        }
        if (sub === "source") {
          const [kind, ...referenceParts] = rest.split(/\s+/);
          const reference = referenceParts.join(" ");
          let source: DecisionSource;
          if (kind === "current" && !reference) source = sourceWithIdentity(readConfig().source, "current");
          else if ((kind === "classifier" || kind === "chat") && reference) {
            const { provider, model } = parseModelReference(reference);
            source = sourceWithIdentity(readConfig().source, kind, provider, model);
          } else {
            return report(ctx, "Usage: /adaptive-reasoning source current | source classifier <provider/model> | source chat <provider/model>", "warning");
          }
          writeConfig({ source });
          return report(ctx, `Decision source set to ${sourceLabel(source)}. API overrides were ${source.apiKey || source.baseUrl ? "kept" : "reset"}.`);
        }
        if (sub === "targets" || sub === "protect") {
          const levels = parseLevelList(rest);
          const current = readConfig();
          const candidate = sub === "targets" ? { ...current, targetLevels: levels } : { ...current, protectedLevels: levels };
          const errors = validateConfig(candidate);
          if (errors.length) return report(ctx, errors.join(" "), "warning");
          writeConfig(sub === "targets" ? { targetLevels: levels } : { protectedLevels: levels });
          return report(ctx, `${sub === "targets" ? "Automatic choices" : "Protected current levels"}: ${levels.join(", ") || "(none)"}.`);
        }
        if (sub === "api-key") {
          if (!rest) return report(ctx, "Usage: /adaptive-reasoning api-key <key|clear>", "warning");
          const source = { ...readConfig().source, apiKey: rest === "clear" ? undefined : rest };
          writeConfig({ source });
          return report(ctx, `Decision API key override: ${maskKey(source.apiKey)}.`);
        }
        if (sub === "base-url") {
          if (!rest) return report(ctx, "Usage: /adaptive-reasoning base-url <url|clear>", "warning");
          if (rest !== "clear") {
            const error = validateBaseUrl(rest);
            if (error) return report(ctx, error, "warning");
          }
          const source = { ...readConfig().source, baseUrl: rest === "clear" ? undefined : rest.replace(/\/+$/, "") };
          writeConfig({ source });
          return report(ctx, `Decision base URL override: ${source.baseUrl ?? "cleared"}.`);
        }
        if (sub === "chat-reasoning") {
          const levels = parseLevelList(rest);
          if (levels.length !== 1) return report(ctx, `Usage: /adaptive-reasoning chat-reasoning <${THINKING_LEVELS.join("|")}>`, "warning");
          writeConfig({ chatReasoning: levels[0] });
          return report(ctx, `Chat decision calls will use ${levels[0]} reasoning.`);
        }
        if (sub === "timeout") {
          const timeoutMs = Number(rest);
          if (!Number.isInteger(timeoutMs)) return report(ctx, "Usage: /adaptive-reasoning timeout <milliseconds>", "warning");
          const candidate = { ...readConfig(), timeoutMs };
          const errors = validateConfig(candidate);
          if (errors.length) return report(ctx, errors.join(" "), "warning");
          writeConfig({ timeoutMs });
          return report(ctx, `Decision timeout set to ${timeoutMs} ms.`);
        }
        if (sub === "test") return await runTest(ctx, rest || "What are the recent Biber releases?");
        if (trimmed && sub !== "settings") return report(ctx, `Unknown argument "${trimmed}".\n${USAGE}`, "warning");

        if (!ctx.hasUI) return report(ctx, `${statusText(readConfig(), pi.getThinkingLevel())}\n${USAGE}`);
        await wizard(ctx, pi);
      } catch (error) {
        report(ctx, `Adaptive reasoning: ${error instanceof Error ? error.message : String(error)}`, "error");
      }
    },
  });
}

async function chooseSource(ctx: ExtensionCommandContext, config: AdaptiveReasoningConfig): Promise<DecisionSource | undefined> {
  const kind = await ctx.ui.select("Decision source", [
    "Current pi chat model (follows /model)",
    "Decision/classifier model (for example Jev)",
    "Specific configured chat model",
  ]);
  if (!kind) return undefined;
  if (kind.startsWith("Current")) return sourceWithIdentity(config.source, "current");

  const isClassifier = kind.startsWith("Decision");
  const models = isClassifier
    ? [...ctx.modelRegistry.getModelsOfType("classifier")]
    : [...ctx.modelRegistry.getAvailable()];
  const labels = models
    .map((model) => ({ provider: model.provider, model: model.id, label: `${model.provider}/${model.id} — ${model.name}` }))
    .sort((a, b) => a.label.localeCompare(b.label));
  const how = await ctx.ui.select(`Choose a ${isClassifier ? "decision" : "chat"} model`, ["Type provider/model…", ...labels.map((item) => item.label)]);
  if (!how) return undefined;
  let reference: string | undefined;
  if (how === "Type provider/model…") {
    reference = await ctx.ui.input("Model reference (provider/model; model id may contain slashes)", "");
    if (!reference?.trim()) return undefined;
  } else {
    const selected = labels.find((item) => item.label === how);
    if (selected) reference = `${selected.provider}/${selected.model}`;
  }
  if (!reference) return undefined;
  const { provider, model } = parseModelReference(reference);
  return sourceWithIdentity(config.source, isClassifier ? "classifier" : "chat", provider, model);
}

async function editLevels(ctx: ExtensionCommandContext, config: AdaptiveReasoningConfig, target: boolean): Promise<void> {
  const title = target ? "Automatic choices (comma-separated)" : "Protected current levels (comma-separated; empty allowed)";
  const initial = target ? config.targetLevels.join(", ") : config.protectedLevels.join(", ");
  const entered = await ctx.ui.input(title, initial);
  if (entered === undefined) return;
  const levels = parseLevelList(entered);
  const candidate = target ? { ...config, targetLevels: levels } : { ...config, protectedLevels: levels };
  const errors = validateConfig(candidate);
  if (errors.length) return report(ctx, errors.join(" "), "warning");
  writeConfig(target ? { targetLevels: levels } : { protectedLevels: levels });
}

async function wizard(ctx: ExtensionCommandContext, pi: ExtensionAPI): Promise<void> {
  for (;;) {
    const config = readConfig();
    const choice = await ctx.ui.select("Adaptive reasoning — settings", [
      `Enabled: ${config.enabled ? "yes" : "no"}`,
      `Scope: ${config.scope === "first" ? "first user message" : "every user message"}`,
      `Decision source: ${sourceLabel(config.source)}`,
      `API key override: ${maskKey(config.source.apiKey)}`,
      `Base URL override: ${config.source.baseUrl ?? "model endpoint"}`,
      `Automatic choices: ${config.targetLevels.join(", ")}`,
      `Protected current levels: ${config.protectedLevels.join(", ") || "(none)"}`,
      `Chat decision reasoning: ${config.chatReasoning}`,
      `Decision timeout: ${config.timeoutMs} ms`,
      "Test a prompt (does not change reasoning)",
      "Done",
    ]);
    if (!choice || choice === "Done") break;

    if (choice.startsWith("Enabled:")) writeConfig({ enabled: !config.enabled });
    else if (choice.startsWith("Scope:")) {
      const scope = await ctx.ui.select("When should adaptive reasoning run?", [
        "First user message of each chat",
        "Every user message",
      ]);
      if (scope) writeConfig({ scope: scope.startsWith("First") ? "first" : "all" });
    } else if (choice.startsWith("Decision source:")) {
      const source = await chooseSource(ctx, config);
      if (source) writeConfig({ source });
    } else if (choice.startsWith("API key override:")) {
      const key = await ctx.ui.input("API key override (blank keeps current; 'clear' uses pi credentials)", "");
      if (key?.trim()) writeConfig({ source: { ...config.source, apiKey: key.trim() === "clear" ? undefined : key.trim() } });
    } else if (choice.startsWith("Base URL override:")) {
      const value = await ctx.ui.input("Base URL override (blank keeps current; 'clear' uses model endpoint)", config.source.baseUrl ?? "");
      if (value !== undefined && value.trim()) {
        if (value.trim() === "clear") writeConfig({ source: { ...config.source, baseUrl: undefined } });
        else {
          const error = validateBaseUrl(value.trim());
          if (error) report(ctx, error, "warning");
          else writeConfig({ source: { ...config.source, baseUrl: value.trim().replace(/\/+$/, "") } });
        }
      }
    } else if (choice.startsWith("Automatic choices:")) await editLevels(ctx, config, true);
    else if (choice.startsWith("Protected current levels:")) await editLevels(ctx, config, false);
    else if (choice.startsWith("Chat decision reasoning:")) {
      const level = await ctx.ui.select("Reasoning for the small chat-model decision call", [...THINKING_LEVELS]);
      if (level) writeConfig({ chatReasoning: level as ThinkingLevel });
    } else if (choice.startsWith("Decision timeout:")) {
      const value = await ctx.ui.input("Decision timeout in milliseconds (100–120000)", String(config.timeoutMs));
      if (value !== undefined) {
        const timeoutMs = Number(value);
        const errors = validateConfig({ ...config, timeoutMs });
        if (errors.length) report(ctx, errors.join(" "), "warning");
        else writeConfig({ timeoutMs });
      }
    } else if (choice.startsWith("Test a prompt")) {
      const prompt = await ctx.ui.input("Prompt to classify", "What are the recent Biber releases?");
      if (prompt?.trim()) await runTest(ctx, prompt.trim());
    }
  }
  report(ctx, statusText(readConfig(), pi.getThinkingLevel()));
}
