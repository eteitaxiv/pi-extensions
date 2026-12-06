import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
  collectVariables,
  substituteVariables,
  variablesFilePath,
  volatileTimeEnabled,
} from "./src/variables.ts";

export { loadProfile, substituteVariables, timeVariables } from "./src/variables.ts";

/** Substitute in place so later before_agent_start handlers retain their sections. */
export default function variablesExtension(pi: ExtensionAPI): void {
  let reportedError: string | undefined;

  pi.on("before_agent_start", async (event, ctx) => {
    let variables: Record<string, string>;
    try {
      variables = collectVariables();
      reportedError = undefined;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (reportedError !== message) {
        reportedError = message;
        const warning = `Variables substitution skipped: ${message}`;
        if (ctx.hasUI) ctx.ui.notify(warning, "error");
        else console.error(`[pi-ete-variables] ${warning}`);
      }
      return;
    }

    const substitute = (text: string) => substituteVariables(text, variables);
    const options = event.systemPromptOptions;
    if (options.customPrompt) options.customPrompt = substitute(options.customPrompt);
    if (options.appendSystemPrompt) options.appendSystemPrompt = substitute(options.appendSystemPrompt);
    for (const name of Object.keys(options.sections)) options.sections[name] = substitute(options.sections[name]);
    for (let index = 0; index < options.promptGuidelines.length; index++) {
      options.promptGuidelines[index] = substitute(options.promptGuidelines[index]);
    }
    for (const tool of Object.keys(options.toolGuidelines)) {
      options.toolGuidelines[tool] = options.toolGuidelines[tool].map(substitute);
    }
  });

  pi.registerCommand("variables", {
    description: "Show the variables file, defined profile keys, and volatile-clock setting",
    handler: async (_args, ctx) => {
      const keys = Object.keys(collectVariables()).filter((key) => !key.startsWith("CURRENT_")).sort();
      const message = [
        `Variables file: ${variablesFilePath()}`,
        `Profile keys: ${keys.length ? keys.join(", ") : "(none)"}`,
        `Volatile CURRENT_* values: ${volatileTimeEnabled() ? "enabled (may invalidate prompt caching)" : "disabled"}`,
      ].join("\n");
      if (ctx.hasUI) ctx.ui.notify(message, "info");
      else process.stdout.write(`${message}\n`);
    },
  });
}
