/**
 * The `/title` and `/title-settings` commands.
 *
 * Handlers depend only on this module's narrow context/deps types (mocked in
 * tests); index.ts wires them to Pi's ExtensionAPI. Both commands work with
 * arguments (scriptable, for hosts like web UIs) and interactively (dialog).
 */
import type { GeneratedTitle } from "./title.ts";
import {
  effectiveAuto,
  readConfig,
  readSessionOverride,
  validateModelRef,
  writeConfig,
  type SessionOverride,
  type TitlesConfig,
} from "./settings.ts";

export interface TitleCommandContext {
  hasUI: boolean;
  ui: {
    notify(message: string, type?: "info" | "warning" | "error"): void;
    setStatus(key: string, text: string | undefined): void;
    select(title: string, options: string[]): Promise<string | undefined>;
    input(title: string, placeholder?: string): Promise<string | undefined>;
  };
}

/** Notify through the UI, or plain stdout when no UI host is attached (print/json modes). */
function say(
  ctx: TitleCommandContext,
  message: string,
  type?: "info" | "warning" | "error",
): void {
  if (ctx.hasUI) ctx.ui.notify(message, type);
  else process.stdout.write(`${message}\n`);
}

export interface ResolvedTitleModel {
  /** Human-readable description for notifications. */
  label: string;
  /** Set when the configured model was unavailable and a fallback is used. */
  warning?: string;
  generate(transcript: string): Promise<GeneratedTitle>;
}

export interface TitleDeps {
  /** Config file path override (tests). */
  configPath?: string;
  getSessionName(): string | undefined;
  setSessionName(name: string): void;
  /** Persist a per-session auto-title override in the session file. */
  appendOverride(override: SessionOverride): void;
  /** Latest override on the active branch, or undefined. */
  getOverride(): SessionOverride | undefined;
  /** The active transcript as plain text; empty when there is nothing to name. */
  buildTranscript(): string;
  /** Resolve the title model per settings; undefined when none is available. */
  resolveModel(): ResolvedTitleModel | undefined;
  /** Chat models available for the picker, as "provider/id — Name". */
  listModels(): Promise<Array<{ ref: string; label: string }>>;
}

const AUTO_VALUES = new Set(["on", "off", "true", "false", "yes", "no", "1", "0"]);
const toBool = (value: string): boolean => ["on", "true", "yes", "1"].includes(value.toLowerCase());
const describeAuto = (value: boolean): string => (value ? "on" : "off");

function summary(deps: TitleDeps, config: TitlesConfig): string {
  const override = deps.getOverride();
  const lines = [
    `Auto-title (default for new chats): ${describeAuto(config.auto)}`,
    `Auto-title (this chat): ${
      override?.auto === undefined ? "inherit" : describeAuto(override.auto)
    } (effective: ${describeAuto(effectiveAuto(config, override))})`,
    `Title model: ${config.model ?? "session model"}`,
  ];
  if (deps.configPath) lines.push(`Config file: ${deps.configPath}`);
  return lines.join("\n");
}

/** `/title` — set a manual title from arguments, or generate/regenerate one. */
export async function runTitleCommand(
  args: string,
  deps: TitleDeps,
  ctx: TitleCommandContext,
): Promise<void> {
  const manual = args.trim();
  if (manual) {
    deps.setSessionName(manual);
    say(ctx, `Session titled: "${manual}"`, "info");
    return;
  }

  const transcript = deps.buildTranscript();
  if (!transcript.trim()) {
    say(ctx, "The session has no text to name yet.", "warning");
    return;
  }
  const resolved = deps.resolveModel();
  if (!resolved) {
    say(
      ctx,
      "No title model available: set one with /title-settings model <provider/model-id>, or select a session model.",
      "error",
    );
    return;
  }
  if (resolved.warning) say(ctx, resolved.warning, "warning");

  ctx.ui.setStatus("titles", "Generating session title…");
  try {
    const result = await resolved.generate(transcript);
    deps.setSessionName(result.title);
    say(ctx, `Session titled: "${result.title}" (${resolved.label})`, "info");
  } catch (error) {
    say(ctx, error instanceof Error ? error.message : String(error), "error");
  } finally {
    ctx.ui.setStatus("titles", undefined);
  }
}

/**
 * `/title-settings` — view and change settings. Argument forms (scriptable):
 *   auto on|off           global default for new chats
 *   chat on|off|inherit   override for the current chat
 *   model <provider/id>   title model ("model clear" reverts to session model)
 * With no arguments: interactive dialog when a UI is available, summary otherwise.
 */
export async function runTitleSettingsCommand(
  args: string,
  deps: TitleDeps,
  ctx: TitleCommandContext,
): Promise<void> {
  const [first, ...rest] = args.trim().split(/\s+/).filter(Boolean);
  const config = readConfig(deps.configPath);

  if (!first) {
    if (!ctx.hasUI) {
      say(ctx, summary(deps, config), "info");
      return;
    }
    await settingsDialog(deps, ctx, config);
    return;
  }

  const sub = first.toLowerCase();
  if (sub === "show") {
    say(ctx, summary(deps, config), "info");
    return;
  }

  if (sub === "auto") {
    const value = rest[0]?.toLowerCase();
    if (!value || !AUTO_VALUES.has(value)) {
      say(ctx, "Usage: /title-settings auto <on|off>", "warning");
      return;
    }
    const next = { ...config, auto: toBool(value) };
    writeConfig(next, deps.configPath);
    say(ctx, `Auto-title (default for new chats): ${describeAuto(next.auto)}`, "info");
    return;
  }

  if (sub === "chat") {
    const value = rest[0]?.toLowerCase();
    if (value !== "on" && value !== "off" && value !== "inherit") {
      say(ctx, "Usage: /title-settings chat <on|off|inherit>", "warning");
      return;
    }
    const override: SessionOverride = value === "inherit" ? {} : { auto: value === "on" };
    deps.appendOverride(override);
    const effective = effectiveAuto(config, override);
    say(
      ctx,
      `Auto-title (this chat): ${value === "inherit" ? `inherit (${describeAuto(effective)})` : value}`,
      "info",
    );
    return;
  }

  if (sub === "model") {
    const value = rest.join(" ").trim();
    if (!value) {
      say(ctx, summary(deps, config), "info");
      return;
    }
    if (["clear", "default", "session"].includes(value.toLowerCase())) {
      const next = { ...config, model: null };
      writeConfig(next, deps.configPath);
      say(ctx, "Title model: session model", "info");
      return;
    }
    const problem = validateModelRef(value);
    if (problem) {
      say(ctx, problem, "error");
      return;
    }
    const next = { ...config, model: value };
    writeConfig(next, deps.configPath);
    say(ctx, `Title model: ${value}`, "info");
    return;
  }

  say(
    ctx,
    "Usage: /title-settings [auto <on|off>] [chat <on|off|inherit>] [model <provider/model-id>|clear] [show]",
    "warning",
  );
}

async function settingsDialog(
  deps: TitleDeps,
  ctx: TitleCommandContext,
  initial: TitlesConfig,
): Promise<void> {
  let config = initial;
  for (;;) {
    const override = deps.getOverride();
    const options = [
      `Auto-title (default for new chats): ${describeAuto(config.auto)}`,
      `Auto-title (this chat): ${
        override?.auto === undefined ? "inherit" : describeAuto(override.auto)
      }`,
      `Title model: ${config.model ?? "session model"}`,
      "Done",
    ];
    const choice = await ctx.ui.select("Title settings", options);
    if (!choice || choice === options[3]) return;

    if (choice === options[0]) {
      config = { ...config, auto: !config.auto };
      writeConfig(config, deps.configPath);
      say(ctx, `Auto-title (default for new chats): ${describeAuto(config.auto)}`, "info");
    } else if (choice === options[1]) {
      const next: SessionOverride =
        override?.auto === undefined ? { auto: true } : override.auto ? { auto: false } : {};
      deps.appendOverride(next);
      say(
        ctx,
        `Auto-title (this chat): ${
          next.auto === undefined ? `inherit (${describeAuto(config.auto)})` : describeAuto(next.auto)
        }`,
        "info",
      );
    } else if (choice === options[2]) {
      const picked = await pickModel(deps, ctx);
      if (picked === undefined) continue;
      config = { ...config, model: picked };
      writeConfig(config, deps.configPath);
      say(ctx, `Title model: ${picked ?? "session model"}`, "info");
    }
  }
}

/** Returns the chosen "provider/id", null for the session model, undefined when cancelled. */
async function pickModel(
  deps: TitleDeps,
  ctx: TitleCommandContext,
): Promise<string | null | undefined> {
  const available = await deps.listModels();
  const options = [
    "Session model (default)",
    ...available.map((model) => `${model.ref} — ${model.label}`),
    "Enter manually…",
  ];
  const choice = await ctx.ui.select("Title model", options);
  if (choice === undefined) return undefined;
  if (choice === options[0]) return null;
  if (choice === options[options.length - 1]) {
    for (;;) {
      const entered = await ctx.ui.input("Title model", "provider/model-id");
      if (entered === undefined) return undefined;
      const value = entered.trim();
      if (!value) return undefined;
      const problem = validateModelRef(value);
      if (!problem) return value;
      say(ctx, problem, "warning");
    }
  }
  return choice.split(" — ")[0];
}
