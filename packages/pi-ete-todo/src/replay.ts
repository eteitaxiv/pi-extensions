/**
 * Branch replay: reconstruct task state from the session's own entries.
 *
 * Two sources carry the same snapshot shape:
 * - custom entries of type `pi-ete-todo-state` (and the legacy
 *   `rpiv-todo-state` written by the third-party tool);
 * - `toolResult` messages for the `todo` tool, for sessions that predate
 *   custom entries or calls made directly by the model.
 *
 * Custom entries win when both exist: they are appended at commit time for
 * every mutation, including calls made through another tool (codemode), which
 * never land as a standalone toolResult on the branch.
 */
import { EMPTY_STATE, LEGACY_STATE_ENTRY_TYPE, STATE_ENTRY_TYPE, type Task, type TaskDetails, type TaskState, type TaskStatus } from "./types.ts";

const TASK_STATUSES: ReadonlySet<unknown> = new Set<TaskStatus>([
  "pending",
  "in_progress",
  "completed",
  "deleted",
]);

const STATE_ENTRY_TYPES: ReadonlySet<string> = new Set([STATE_ENTRY_TYPE, LEGACY_STATE_ENTRY_TYPE]);

const optional = (value: unknown, valid: (v: unknown) => boolean): boolean =>
  value === undefined || valid(value);
const isString = (v: unknown): boolean => typeof v === "string";

function isTask(value: unknown): value is Task {
  if (!value || typeof value !== "object") return false;
  const t = value as Record<string, unknown>;
  return (
    Number.isSafeInteger(t.id) &&
    typeof t.subject === "string" &&
    TASK_STATUSES.has(t.status) &&
    optional(t.description, isString) &&
    optional(t.activeForm, isString) &&
    optional(t.owner, isString) &&
    optional(t.blockedBy, (v) => Array.isArray(v) && v.every((id) => Number.isSafeInteger(id))) &&
    optional(t.metadata, (v) => typeof v === "object" && v !== null)
  );
}

/** Defensive shape check: a corrupt snapshot is skipped whole. */
export function isTaskDetails(value: unknown): value is TaskDetails {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return Array.isArray(v.tasks) && v.tasks.every(isTask) && Number.isSafeInteger(v.nextId);
}

function stateOf(details: TaskDetails): TaskState {
  return { tasks: details.tasks.map((t) => ({ ...t })), nextId: details.nextId };
}

export interface BranchSource {
  sessionManager: { getBranch(): Iterable<unknown> };
}

/** Replay the current branch; last valid snapshot wins. */
export function replayFromBranch(ctx: BranchSource): TaskState {
  let fromEntries: TaskState | undefined;
  let fromToolResults: TaskState | undefined;
  for (const entry of ctx.sessionManager.getBranch()) {
    const e = entry as {
      type?: string;
      customType?: string;
      data?: unknown;
      message?: { role?: string; toolName?: string; details?: unknown };
    };
    if (e.type === "custom") {
      if (e.customType && STATE_ENTRY_TYPES.has(e.customType) && isTaskDetails(e.data)) {
        fromEntries = stateOf(e.data);
      }
      continue;
    }
    if (e.type !== "message") continue;
    const msg = e.message;
    if (msg?.role !== "toolResult" || msg.toolName !== "todo") continue;
    if (!isTaskDetails(msg.details)) continue;
    fromToolResults = stateOf(msg.details);
  }
  return fromEntries ?? fromToolResults ?? { tasks: [...EMPTY_STATE.tasks], nextId: EMPTY_STATE.nextId };
}