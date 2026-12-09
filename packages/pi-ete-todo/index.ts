/**
 * pi-ete-todo — a task list the model can plan with.
 *
 * The `todo` tool keeps the parameter shape of the tool it replaces. State
 * lives in the session file: every mutation appends a `pi-ete-todo-state`
 * snapshot, and session start / compaction / tree navigation replay the last
 * snapshot on the active branch. Legacy `rpiv-todo-state` entries are read so
 * existing sessions keep their tasks.
 *
 * UI is deliberately thin: a live widget above the composer in TUI and RPC
 * hosts, and a static `/todos` overlay in the terminal. Headless runs get the
 * tool without any UI calls.
 */
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { truncateToWidth } from "@earendil-works/pi-tui";

import { applyTaskMutation, changesState } from "./src/reducer.ts";
import { replayFromBranch } from "./src/replay.ts";
import { buildToolResult, renderCommand, renderWidget } from "./src/render.ts";
import { prepareTodoArguments, TodoParamsSchema } from "./src/schema.ts";
import {
  COMMAND_NAME,
  EMPTY_STATE,
  STATE_ENTRY_TYPE,
  TOOL_LABEL,
  TOOL_NAME,
  WIDGET_KEY,
  type TaskMutationParams,
  type TaskState,
} from "./src/types.ts";

export { applyTaskMutation, changesState, isTransitionValid } from "./src/reducer.ts";
export { isTaskDetails, replayFromBranch } from "./src/replay.ts";
export {
  buildToolResult,
  formatContent,
  formatTaskLine,
  renderCommand,
  renderGrouped,
  renderWidget,
  sanitizeTerminalText,
} from "./src/render.ts";
export { prepareTodoArguments, TodoParamsSchema } from "./src/schema.ts";
export {
  COMMAND_NAME,
  LEGACY_STATE_ENTRY_TYPE,
  STATE_ENTRY_TYPE,
  TOOL_NAME,
  WIDGET_KEY,
} from "./src/types.ts";
export type {
  Task,
  TaskAction,
  TaskDetails,
  TaskMutationParams,
  TaskState,
  TaskStatus,
} from "./src/types.ts";

const DESCRIPTION =
  "Manage a task list for multi-step work. Actions: create (one task via subject, or several independent tasks via tasks[]), update (status/fields/dependencies by id), list (optionally filtered by status), get (one task), delete (tombstone), clear (reset all). Status: pending → in_progress → completed, plus deleted.";

const PROMPT_SNIPPET = "Track multi-step work with a task list";

const PROMPT_GUIDELINES = [
  "Use todo for work with 3+ steps, when the user gives a list of tasks, or right after new instructions to capture requirements. Skip it for single trivial tasks and purely conversational requests.",
  "Mark a task in_progress before starting it and completed immediately when done — never batch completions. At most one task per owner may be in_progress; pass activeForm (present continuous, e.g. 'writing tests') when starting one.",
  "Never mark a task completed while tests fail, the implementation is partial, or errors are unresolved — keep it in_progress and create a task for the blocker.",
  "Use blockedBy for dependencies (A is blocked by B): blockedBy on create, addBlockedBy/removeBlockedBy on update. Cycles and self-blocks are rejected. list hides deleted tasks unless includeDeleted:true.",
];

export default function todoExtension(pi: ExtensionAPI): void {
  let state: TaskState = { tasks: [...EMPTY_STATE.tasks], nextId: EMPTY_STATE.nextId };

  const refreshWidget = (ctx: ExtensionContext): void => {
    if (!ctx.hasUI) return;
    ctx.ui.setWidget(WIDGET_KEY, renderWidget(state));
  };

  const replay = (ctx: ExtensionContext): void => {
    state = replayFromBranch(ctx);
    refreshWidget(ctx);
  };

  pi.registerTool({
    name: TOOL_NAME,
    label: TOOL_LABEL,
    description: DESCRIPTION,
    promptSnippet: PROMPT_SNIPPET,
    promptGuidelines: PROMPT_GUIDELINES,
    parameters: TodoParamsSchema,
    prepareArguments: prepareTodoArguments,

    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const action = params.action;
      const result = applyTaskMutation(state, action, params as TaskMutationParams);
      state = result.state;
      const toolResult = buildToolResult(action, params as TaskMutationParams, state, result.op);
      if (changesState(result.op)) {
        // Persist on the calling session's branch. Calls made through another
        // tool (codemode) never land as a standalone toolResult, so this entry
        // is what makes replay possible.
        pi.appendEntry(STATE_ENTRY_TYPE, toolResult.details);
        refreshWidget(ctx);
      }
      return toolResult;
    },
  });

  pi.registerCommand(COMMAND_NAME, {
    description: "Show all todos on the current branch, grouped by status",
    handler: async (_args, ctx) => {
      const text = renderCommand(state);
      if (!ctx.hasUI) {
        console.log(text);
        return;
      }
      if (ctx.mode !== "tui") {
        ctx.ui.notify(text, "info");
        return;
      }
      await ctx.ui.custom<void>(
        (_tui, theme, keybindings, done) => {
          const lines = text.split("\n");
          return {
            render(width: number): string[] {
              const title = theme.fg("accent", "Todos");
              const hint = theme.fg("dim", "Enter / Esc to close");
              return [title, "", ...lines, "", hint].map((line) => truncateToWidth(line, width));
            },
            handleInput(data: string): void {
              if (
                keybindings.matches(data, "tui.select.cancel") ||
                keybindings.matches(data, "tui.select.confirm")
              ) {
                done();
              }
            },
            invalidate(): void {},
          };
        },
        { overlay: true },
      );
    },
  });

  pi.on("session_start", (_event, ctx) => replay(ctx));
  pi.on("session_compact", (_event, ctx) => replay(ctx));
  pi.on("session_tree", (_event, ctx) => replay(ctx));
}