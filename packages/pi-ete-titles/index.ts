/**
 * pi-ete-titles — session titles for Pi.
 *
 * `/title` generates a title for the current session (or regenerates an
 * existing one; `/title <text>` sets one manually). `/title-settings`
 * configures automatic titling and the model used for it — naming is a
 * classification task, so a cheap model is usually enough.
 *
 * Auto-titling fires after a turn ends on any session that has content but
 * no name, once per process, in the background (it never blocks the turn).
 * Per-session overrides live in the session file itself as custom entries,
 * so they survive restarts and follow forks.
 *
 * Title prompt, parsing, and transcript bounding adapted from agegr/pi-web
 * (MIT, Copyright (c) 2026 agegr).
 */
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { Api, Model } from "@earendil-works/pi-ai";

import {
  runTitleCommand,
  runTitleSettingsCommand,
  type ResolvedTitleModel,
  type TitleDeps,
} from "./src/command.ts";
import {
  SESSION_OVERRIDE_TYPE,
  configFilePath,
  effectiveAuto,
  readConfig,
  readSessionOverride,
} from "./src/settings.ts";
import { generateTitle } from "./src/title.ts";
import { buildTitleTranscript } from "./src/transcript.ts";

export { buildTitleTranscript } from "./src/transcript.ts";
export { parseGeneratedTitle, generateTitle, resolveTitleThinkingLevel } from "./src/title.ts";
export {
  effectiveAuto,
  readConfig,
  readSessionOverride,
  validateModelRef,
  writeConfig,
} from "./src/settings.ts";
export { runTitleCommand, runTitleSettingsCommand } from "./src/command.ts";

export default function titlesExtension(pi: ExtensionAPI): void {
  let inFlight = false;

  const buildTranscript = (ctx: ExtensionContext): string => {
    const manager = ctx.sessionManager;
    if (!manager.getEntries().length) return "";
    const projection = manager.buildSessionProjection();
    return buildTitleTranscript(projection.messages as AgentMessage[]);
  };

  const generateAndRecord = async (
    ctx: ExtensionContext,
    model: Model<Api>,
    transcript: string,
  ) => {
    const result = await generateTitle({ registry: ctx.modelRegistry, model, transcript });
    if (result.usage) {
      const usage = result.usage;
      const rates = model.cost ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
      const perMillion = (tokens: number, rate: number) => (tokens * rate) / 1_000_000;
      const cost = {
        input: perMillion(usage.input, rates.input),
        output: perMillion(usage.output, rates.output),
        cacheRead: perMillion(usage.cacheRead, rates.cacheRead),
        cacheWrite: perMillion(usage.cacheWrite, rates.cacheWrite),
      };
      pi.appendUsage({
        kind: "pi-ete-titles",
        provider: model.provider,
        model: model.id,
        usage: {
          ...usage,
          totalTokens: usage.input + usage.output + usage.cacheRead + usage.cacheWrite,
          cost: { ...cost, total: cost.input + cost.output + cost.cacheRead + cost.cacheWrite },
        },
        note: "session title",
      });
    }
    return result;
  };

  const resolveModel = (ctx: ExtensionContext): ResolvedTitleModel | undefined => {
    const config = readConfig();
    if (config.model) {
      const separator = config.model.indexOf("/");
      const found = ctx.modelRegistry.find(
        config.model.slice(0, separator),
        config.model.slice(separator + 1),
      );
      if (found) {
        return {
          label: config.model,
          generate: (transcript) => generateAndRecord(ctx, found, transcript),
        };
      }
      if (ctx.model) {
        return {
          label: `session model (${ctx.model.provider}/${ctx.model.id})`,
          warning: `Configured title model "${config.model}" was not found; using the session model.`,
          generate: (transcript) => generateAndRecord(ctx, ctx.model as Model<Api>, transcript),
        };
      }
      return undefined;
    }
    if (!ctx.model) return undefined;
    return {
      label: `session model (${ctx.model.provider}/${ctx.model.id})`,
      generate: (transcript) => generateAndRecord(ctx, ctx.model as Model<Api>, transcript),
    };
  };

  const deps = (ctx: ExtensionContext): TitleDeps => ({
    configPath: configFilePath(),
    getSessionName: () => pi.getSessionName(),
    setSessionName: (name) => pi.setSessionName(name),
    appendOverride: (override) => pi.appendEntry(SESSION_OVERRIDE_TYPE, override),
    getOverride: () =>
      readSessionOverride(ctx.sessionManager.getEntries(), ctx.sessionManager.getLeafId()),
    buildTranscript: () => buildTranscript(ctx),
    resolveModel: () => resolveModel(ctx),
    listModels: async () => {
      const models = await ctx.modelRegistry.getAvailableOfType("chat");
      return models.map((model) => ({ ref: `${model.provider}/${model.id}`, label: model.name }));
    },
  });

  pi.registerCommand("title", {
    description:
      "Generate or regenerate this session's title; /title <text> sets one manually",
    handler: async (args, ctx) => {
      await runTitleCommand(args, deps(ctx), ctx);
    },
  });

  pi.registerCommand("title-settings", {
    description:
      "Configure auto-title and the title model: /title-settings [auto <on|off>] [chat <on|off|inherit>] [model <provider/id>|clear]",
    handler: async (args, ctx) => {
      await runTitleSettingsCommand(args, deps(ctx), ctx);
    },
  });

  // A fresh session (or a resumed unnamed one) gets titled once, in the
  // background, after its first settled turn. Named sessions are never
  // renamed automatically — regeneration is what /title is for. Headless
  // runs (print/json modes: scripts, schedules, subagent children) never
  // auto-title: a background model call must never surprise a scripted run.
  pi.on("turn_end", (event, ctx) => {
    if (ctx.mode !== "tui" && ctx.mode !== "rpc") return;
    const stopReason = (event.message as { stopReason?: string } | undefined)?.stopReason;
    if (stopReason === "error" || stopReason === "aborted") return;
    if (pi.getSessionName()) return;
    if (inFlight) return;

    const config = readConfig();
    const override = readSessionOverride(
      ctx.sessionManager.getEntries(),
      ctx.sessionManager.getLeafId(),
    );
    if (!effectiveAuto(config, override)) return;

    inFlight = true;
    void (async () => {
      try {
        const transcript = buildTranscript(ctx);
        if (!transcript.trim()) return;
        const resolved = resolveModel(ctx);
        if (!resolved) return;
        if (resolved.warning) ctx.ui.notify(resolved.warning, "warning");
        const result = await resolved.generate(transcript);
        pi.setSessionName(result.title);
        ctx.ui.notify(`Session titled: "${result.title}"`, "info");
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        ctx.ui.notify(`Auto-title failed: ${message}`, "warning");
      } finally {
        inFlight = false;
      }
    })();
  });

  pi.on("session_start", () => {
    inFlight = false;
  });
}
