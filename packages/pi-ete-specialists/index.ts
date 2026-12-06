/**
 * pi-ete-specialists — file-driven targeted subagents for Pi.
 *
 * One compact tool per specialist agent defined in the agents directory
 * (PI_SPECIALISTS_AGENTS_DIR, else ~/.agents). Each call spawns a fresh
 * headless Pi child with:
 *   - the agent's own system prompt (frontmatter body, replaces the default)
 *   - the agent's tool allowlist (frontmatter `tools`, comma-separated)
 *   - the parent session's model and thinking level (frontmatter overrides)
 *   - no persisted session, no skills, no prompt templates, no context files,
 *     no MCP servers
 *
 * The child's final assistant message streams back while it is produced and
 * is capped per-agent (frontmatter `outputMaxBytes`, default 16 KB) so a
 * specialist that writes large deliverables to files (essays, stat blocks)
 * returns only its summary. Child token usage is credited to the parent.
 * Aborting the call kills the whole child process tree.
 *
 * `/specialist` browses the roster, opens a prompt, runs a specialist, copies
 * a packaged example into the agents directory, or deletes a loaded
 * definition. Tools are registered only when extensions load, so installing
 * or deleting a definition takes effect after /reload or a restart.
 *
 * Process management adapted from sij0sh/minimal-subagents (MIT).
 */
import { truncateTail } from "@earendil-works/pi-coding-agent";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

import { loadAgents, resolveAgentsDir } from "./src/agents.ts";
import { renderPinnedTask } from "./src/child.ts";
import { createSpecialistCommand } from "./src/command.ts";
import { CHILD_ENV, STDERR_MAX_BYTES, STDERR_MAX_LINES, runChild, truncateToolOutput } from "./src/run.ts";

export default function piSpecialists(pi: ExtensionAPI): void {
  // Children load this extension too; the env guard keeps their tool surface
  // to exactly what the parent allowlisted.
  if (process.env[CHILD_ENV] === "1") return;

  const agentsDir = resolveAgentsDir();
  const agents = loadAgents(agentsDir);
  if (!agents.length) console.warn(`[pi-ete-specialists] no agent definitions found in ${agentsDir}`);

  for (const agent of agents) {
    pi.registerTool({
      name: agent.name,
      label: agent.label,
      description: agent.description,
      promptSnippet: `Delegate ${agent.name} work to the ${agent.name} specialist`,
      executionMode: "parallel",
      parameters: Type.Object({
        task: Type.String({ description: `Self-contained task brief for ${agent.label}` }),
      }),
      renderCall(args) {
        const task = typeof args?.task === "string" ? args.task : "";
        return {
          render: (width) => renderPinnedTask(agent.label, width, task),
          invalidate() {},
        };
      },
      async execute(_toolCallId, params, signal, onUpdate, ctx) {
        const result = await runChild(
          ctx.cwd,
          agent,
          {
            model: ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : undefined,
            thinking: ctx.thinkingLevel,
            tools: pi.getActiveTools(),
          },
          params.task,
          signal,
          (state) => onUpdate?.({
            content: [{ type: "text", text: state.output ? truncateToolOutput(state.output, agent.outputMaxBytes) : "(running...)" }],
            details: { model: state.model },
          }),
        );
        const diagnostic = truncateTail(result.stderr.trim(), {
          maxLines: STDERR_MAX_LINES,
          maxBytes: STDERR_MAX_BYTES,
        }).content;
        if (result.exitCode !== 0 || result.stopReason === "error" || result.stopReason === "aborted" || result.errorMessage) {
          throw new Error(`${agent.name} failed: ${result.errorMessage || diagnostic || result.stopReason || `exit code ${result.exitCode}`}`);
        }
        if (!result.output) throw new Error(`${agent.name} failed: child produced no final assistant text`);
        return {
          content: [{ type: "text", text: truncateToolOutput(result.output, agent.outputMaxBytes) }],
          details: { model: result.model },
          usage: result.usage,
        };
      },
    });
  }

  // Registered even with an empty roster: it is how examples get installed.
  pi.registerCommand(
    "specialist",
    createSpecialistCommand({
      agents,
      agentsDir,
      sendUserMessage: (content) => pi.sendUserMessage(content),
    }),
  );
}
