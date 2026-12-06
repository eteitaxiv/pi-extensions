import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import {
  DEFAULT_TIMEOUT_MS,
  SLEEP_TIMEOUT_MS,
  cliPath,
  formatRecallJson,
  prettyJson,
  recallArgs,
  runMnemosyne,
  storeArgs,
} from "./src/cli.ts";

const result = (text: string) => ({ content: [{ type: "text" as const, text }], details: {} });

export default function mnemosyneExtension(pi: ExtensionAPI): void {
  pi.registerTool({
    name: "mnemosyne_remember",
    label: "Mnemosyne: Remember",
    description: "Store a fact, preference, or observation in Mnemosyne memory. Use when the user reveals important context that should persist across sessions.",
    parameters: Type.Object({
      content: Type.String({ description: "The memory content to store." }),
      source: Type.Optional(Type.String({ description: "Source tag for the memory (default: pi)." })),
      importance: Type.Optional(Type.Number({ description: "Importance from 0.0 to 1.0.", minimum: 0, maximum: 1 })),
    }),
    async execute(_id, params) {
      return result(await runMnemosyne("store", storeArgs(params.content, params.source ?? "pi", params.importance)));
    },
  });

  pi.registerTool({
    name: "mnemosyne_recall",
    label: "Mnemosyne: Recall",
    description: "Search Mnemosyne memory by semantic similarity before starting work where prior context may help. Returns full memory content, not the CLI's short display truncation.",
    parameters: Type.Object({
      query: Type.String({ description: "Natural-language query describing the context needed." }),
      top_k: Type.Optional(Type.Number({ description: "Maximum results (default 5).", minimum: 1, maximum: 50 })),
      explain: Type.Optional(Type.Boolean({ description: "Return the raw recall pipeline payload for diagnosis (default false)." })),
    }),
    async execute(_id, params) {
      const output = await runMnemosyne("recall", recallArgs(params.query, params.top_k, params.explain));
      return result(params.explain ? prettyJson(output) : formatRecallJson(output));
    },
  });

  pi.registerTool({
    name: "mnemosyne_forget",
    label: "Mnemosyne: Forget",
    description: "Delete a memory from Mnemosyne by its ID when the user asks to remove outdated or incorrect information.",
    parameters: Type.Object({ id: Type.String({ description: "Memory ID returned by remember or recall." }) }),
    async execute(_id, params) { return result(await runMnemosyne("delete", [params.id])); },
  });

  pi.registerTool({
    name: "mnemosyne_stats",
    label: "Mnemosyne: Stats",
    description: "Show Mnemosyne database statistics, memory-bank sizes, and model status.",
    parameters: Type.Object({}),
    async execute() { return result(await runMnemosyne("stats", [])); },
  });

  pi.registerTool({
    name: "mnemosyne_sleep",
    label: "Mnemosyne: Sleep",
    description: "Run Mnemosyne consolidation to compress working memories into long-term summaries at the end of a long session.",
    parameters: Type.Object({}),
    async execute() { return result(await runMnemosyne("sleep", [], SLEEP_TIMEOUT_MS)); },
  });

  pi.registerCommand("mnemosyne", {
    description: "Show the Mnemosyne CLI configuration and default timeouts",
    handler: async (_args, ctx) => {
      const message = `Mnemosyne CLI: ${cliPath()}\nDefault timeout: ${DEFAULT_TIMEOUT_MS / 1000}s; sleep timeout: ${SLEEP_TIMEOUT_MS / 1000}s\nRecall content cap: ${process.env.MNEMOSYNE_RECALL_CONTENT_CAP ?? "10000"} characters`;
      if (ctx.hasUI) ctx.ui.notify(message, "info");
      else process.stdout.write(`${message}\n`);
    },
  });
}
