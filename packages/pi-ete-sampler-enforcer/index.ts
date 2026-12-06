import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { DEFAULT_CONFIG, loadConfig, saveConfig, type SamplerConfig } from "./src/config.ts";
import { enforceSamplers, parseSamplerArgs } from "./src/enforce.ts";

export { enforceSamplers, parseSamplerArgs } from "./src/enforce.ts";

export default function samplerEnforcerExtension(pi: ExtensionAPI): void {
  let config: SamplerConfig = loadConfig();
  const warnedShapes = new Set<string>();
  const describe = () => `Enforced samplers → top_p: ${config.topP}, temperature: ${config.temperature} (defaults: ${DEFAULT_CONFIG.topP} / ${DEFAULT_CONFIG.temperature})`;

  const enforce = (payload: unknown, source: string): unknown => {
    const result = enforceSamplers(payload, config);
    if (!result.touched) {
      const shape = typeof payload === "object" && payload !== null ? Object.keys(payload).slice(0, 8).join(",") : typeof payload;
      if (!warnedShapes.has(shape)) {
        warnedShapes.add(shape);
        console.error(`[pi-ete-sampler-enforcer] unrecognized payload shape from ${source}: {${shape}} — left unchanged`);
      }
    }
    return result.payload;
  };

  pi.on("before_provider_request", (event) => enforce(event.payload, "before_provider_request"));

  // SDK embeds may expose the lower-level harness hook instead of Pi's provider event.
  const harness = (pi as unknown as { harness?: { hooks?: { on?: (name: string, handler: (event: { payload: unknown }) => { payload: unknown }) => void } } }).harness;
  harness?.hooks?.on?.("before_payload", (event) => ({ payload: enforce(event.payload, "before_payload") }));

  const report = (ctx: ExtensionCommandContext, text: string, kind: "info" | "error" = "info") => {
    if (ctx.hasUI) ctx.ui.notify(text, kind);
    else (kind === "error" ? process.stderr : process.stdout).write(`${text}\n`);
  };

  pi.registerCommand("sampler", {
    description: "Show or enforce top_p and temperature: /sampler [top-p <0-1>] [temp <0-1>] | reset",
    handler: async (args, ctx) => {
      const parsed = parseSamplerArgs(args);
      if (!parsed.ok) return report(ctx, `/sampler: ${parsed.error}\nUsage: /sampler [top-p <0-1>] [temp <0-1>] | reset`, "error");
      config = parsed.reset ? { ...DEFAULT_CONFIG } : { ...config, ...parsed.patch };
      if (args.trim()) saveConfig(config);
      report(ctx, describe());
    },
  });
}
