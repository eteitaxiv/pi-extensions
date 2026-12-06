/**
 * The `/specialist` command: browse, view, run, and lifecycle management.
 *
 * The handler depends only on the host-free modules and a narrow context
 * type (hasUI, notify, confirm, custom), so it is unit-tested with a mock
 * context; index.ts wires it to Pi's ExtensionAPI.
 *
 * Subcommand words (`install-example`, `delete`, `run`) are reserved: they are
 * interpreted as subcommands before a specialist of that name is looked up.
 */
import type { AgentDef } from "./agents.ts";
import { EXAMPLE_NAMES, deleteAgent, installExample, resolveExamplesDir } from "./lifecycle.ts";
import { showSpecialists } from "./view.ts";

/** Tool registration only changes when extensions reload, never mid-session. */
export const RELOAD_HINT = "Run /reload, or restart Pi in hosts without hot reload, to register the change.";

export type SpecialistCommandContext = {
  hasUI: boolean;
  ui: {
    notify(message: string, type?: "info" | "warning" | "error"): void;
    confirm(title: string, message: string): Promise<boolean>;
    custom<T>(factory: unknown, options?: unknown): Promise<T>;
  };
};

export type SpecialistCommandDeps = {
  /** The loaded roster. A successful delete removes its entry; the tool stays registered until reload. */
  agents: AgentDef[];
  agentsDir: string;
  /** Directory holding the packaged examples; defaults to this package's examples/. */
  examplesDir?: string;
  sendUserMessage(content: string): unknown;
};

const YES_FLAGS = new Set(["--yes", "-y"]);

export function createSpecialistCommand(deps: SpecialistCommandDeps): {
  description: string;
  handler: (args: string, ctx: SpecialistCommandContext) => Promise<void>;
} {
  const examplesDir = deps.examplesDir ?? resolveExamplesDir();
  const exampleList = EXAMPLE_NAMES.join("|");
  const roster = (): string => deps.agents.map((agent) => agent.name).join(", ") || "(none)";
  const findAgent = (name: string): AgentDef | undefined =>
    deps.agents.find((candidate) => candidate.name.toLowerCase() === name.toLowerCase());

  const browse = async (ctx: SpecialistCommandContext): Promise<void> => {
    if (!ctx.hasUI) {
      ctx.ui.notify(`Specialists: ${roster()}`, "info");
      return;
    }
    await showSpecialists(deps.agents, ctx);
  };

  const viewOrRun = async (name: string, task: string, ctx: SpecialistCommandContext): Promise<void> => {
    const agent = findAgent(name);
    if (!agent) {
      ctx.ui.notify(`No specialist named '${name}'. Loaded: ${roster()}`, "error");
      return;
    }
    if (task) {
      await deps.sendUserMessage(`Call the ${agent.name} tool now with task: ${task}`);
      return;
    }
    if (!ctx.hasUI) {
      ctx.ui.notify(`${agent.name}: ${agent.description}`, "info");
      return;
    }
    await showSpecialists(deps.agents, ctx, agent.name);
  };

  const installExampleSubcommand = async (rest: string[], ctx: SpecialistCommandContext): Promise<void> => {
    if (rest.length !== 1) {
      ctx.ui.notify(
        `Usage: /specialist install-example <${exampleList}> — copies an example definition into ${deps.agentsDir} without overwriting an existing file.`,
        "warning",
      );
      return;
    }
    const result = installExample(deps.agentsDir, rest[0], examplesDir);
    if (result.ok) {
      ctx.ui.notify(`Installed ${result.name} at ${result.path}. ${RELOAD_HINT}`, "info");
      return;
    }
    ctx.ui.notify(result.message, result.reason === "exists" ? "warning" : "error");
  };

  const deleteSubcommand = async (rest: string[], ctx: SpecialistCommandContext): Promise<void> => {
    const [name, ...flags] = rest;
    if (!name || flags.some((flag) => !YES_FLAGS.has(flag))) {
      ctx.ui.notify(
        `Usage: /specialist delete <name> [--yes] — deletes a loaded definition from ${deps.agentsDir} after confirmation. Loaded: ${roster()}`,
        "warning",
      );
      return;
    }
    const agent = findAgent(name);
    if (!agent) {
      ctx.ui.notify(`No loaded specialist named '${name}'. Loaded: ${roster()}`, "error");
      return;
    }
    if (!flags.length) {
      if (!ctx.hasUI) {
        ctx.ui.notify(
          `Refusing to delete '${agent.name}' without confirmation. Re-run with the explicit form: /specialist delete ${agent.name} --yes`,
          "warning",
        );
        return;
      }
      const confirmed = await ctx.ui.confirm(
        "Delete specialist",
        `Delete ${agent.sourcePath}?\nThe '${agent.name}' tool disappears after /reload or a restart.`,
      );
      if (!confirmed) {
        ctx.ui.notify(`Cancelled; ${agent.name} was kept.`, "info");
        return;
      }
    }
    const result = deleteAgent(deps.agentsDir, agent);
    if (!result.ok) {
      ctx.ui.notify(result.message, result.reason === "missing" ? "warning" : "error");
      return;
    }
    const index = deps.agents.indexOf(agent);
    if (index >= 0) deps.agents.splice(index, 1);
    ctx.ui.notify(`Deleted ${result.path}. The '${agent.name}' tool stays registered until /reload or a restart.`, "info");
  };

  return {
    description: "Browse specialists, view prompts, run one, or manage definitions: /specialist [name] [task] | install-example <quill|anvil> | delete <name> [--yes]",
    async handler(args: string, ctx: SpecialistCommandContext): Promise<void> {
      const [first, ...rest] = args.trim().split(/\s+/).filter(Boolean);
      if (!first) {
        await browse(ctx);
        return;
      }
      const subcommand = first.toLowerCase();
      if (subcommand === "install-example") {
        await installExampleSubcommand(rest, ctx);
        return;
      }
      if (subcommand === "delete") {
        await deleteSubcommand(rest, ctx);
        return;
      }
      if (subcommand === "run" && rest.length) {
        const [name, ...task] = rest;
        await viewOrRun(name, task.join(" "), ctx);
        return;
      }
      await viewOrRun(first, rest.join(" "), ctx);
    },
  };
}
