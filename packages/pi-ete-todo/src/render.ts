/**
 * Pure rendering: task state → model-facing result text, widget lines, and
 * the /todos listing. No Pi imports, so every branch is unit-testable.
 */
import type { Op } from "./reducer.ts";
import type { Task, TaskAction, TaskMutationParams, TaskState, TaskStatus } from "./types.ts";

/** Strip terminal control sequences and layout-breaking characters. */
export function sanitizeTerminalText(value: string): string {
  return (
    value
      .replace(/(?:\u001b\[|\u009b)[0-?]*[ -/]*[@-~]/g, "")
      .replace(/(?:\u001b\]|\u009d)[^\u0007\u009c\u001b]*(?:\u0007|\u009c|\u001b\\)?/g, "")
      .replace(/\u001b./g, "")
      .replace(/[\u2028\u2029]/g, " ")
      .replace(/[\u0000-\u001f\u007f-\u009f]/g, (character) =>
        character === "\n" || character === "\r" || character === "\t" ? " " : "",
      )
      .replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "")
  );
}

const STATUS_ICON: Record<TaskStatus, string> = {
  pending: "○",
  in_progress: "◐",
  completed: "✓",
  deleted: "✗",
};

function blockedSuffix(task: Task): string {
  return task.blockedBy?.length ? ` ⛓ ${task.blockedBy.map((id) => `#${id}`).join(",")}` : "";
}

function activeSuffix(task: Task): string {
  return task.status === "in_progress" && task.activeForm
    ? ` (${sanitizeTerminalText(task.activeForm)})`
    : "";
}

export function formatTaskLine(task: Task): string {
  return `${STATUS_ICON[task.status]} #${task.id} ${sanitizeTerminalText(task.subject)}${activeSuffix(task)}${blockedSuffix(task)}`;
}

function visibleTasks(state: TaskState, includeDeleted: boolean, status?: TaskStatus): Task[] {
  let view = state.tasks;
  if (!includeDeleted) view = view.filter((t) => t.status !== "deleted");
  if (status) view = view.filter((t) => t.status === status);
  return view;
}

/** Grouped list used by the `list` action and the /todos command. */
export function renderGrouped(
  state: TaskState,
  options: { includeDeleted?: boolean; status?: TaskStatus } = {},
): string {
  const view = visibleTasks(state, options.includeDeleted === true, options.status);
  if (view.length === 0) return "No tasks";
  const order: Array<[TaskStatus, string]> = [
    ["in_progress", "In Progress"],
    ["pending", "Pending"],
    ["completed", "Completed"],
    ["deleted", "Deleted"],
  ];
  const lines: string[] = [];
  for (const [status, heading] of order) {
    const group = view.filter((t) => t.status === status);
    if (!group.length) continue;
    lines.push(`── ${heading} ──`);
    for (const task of group) lines.push(formatTaskLine(task));
  }
  return lines.join("\n");
}

function formatGet(task: Task, state: TaskState): string {
  const blocks = state.tasks
    .filter((t) => t.blockedBy?.includes(task.id))
    .map((t) => `#${t.id}`);
  const lines = [`#${task.id} [${task.status}] ${sanitizeTerminalText(task.subject)}`];
  if (task.description) lines.push(`  description: ${sanitizeTerminalText(task.description)}`);
  if (task.activeForm) lines.push(`  activeForm: ${sanitizeTerminalText(task.activeForm)}`);
  if (task.blockedBy?.length) {
    lines.push(`  blockedBy: ${task.blockedBy.map((id) => `#${id}`).join(", ")}`);
  }
  if (blocks.length) lines.push(`  blocks: ${blocks.join(", ")}`);
  if (task.owner) lines.push(`  owner: ${sanitizeTerminalText(task.owner)}`);
  return lines.join("\n");
}

/** Short action result text — the model-facing envelope body. */
export function formatContent(op: Op, state: TaskState): string {
  switch (op.kind) {
    case "create":
      return op.taskIds
        .map((id) => {
          const created = state.tasks.find((x) => x.id === id);
          if (!created) return `Created #${id}`;
          return `Created #${created.id}: ${sanitizeTerminalText(created.subject)} (pending)`;
        })
        .join("\n");
    case "update": {
      if (!op.changed) {
        return `No change: #${op.id} already matches the requested values (status: ${op.toStatus})`;
      }
      const transition = op.fromStatus !== op.toStatus ? ` (${op.fromStatus} → ${op.toStatus})` : "";
      return `Updated #${op.id}${transition}`;
    }
    case "delete":
      return `Deleted #${op.id}: ${sanitizeTerminalText(op.subject)}`;
    case "clear":
      return `Cleared ${op.count} tasks`;
    case "list":
      return renderGrouped(state, { includeDeleted: op.includeDeleted, status: op.statusFilter });
    case "get":
      return formatGet(op.task, state);
    case "error":
      return `Error: ${op.message}`;
  }
}

export function buildToolResult(
  action: TaskAction,
  params: TaskMutationParams,
  state: TaskState,
  op: Op,
): { content: Array<{ type: "text"; text: string }>; details: import("./types.ts").TaskDetails } {
  return {
    content: [{ type: "text", text: formatContent(op, state) }],
    details: {
      action,
      params: params as Record<string, unknown>,
      tasks: state.tasks,
      nextId: state.nextId,
      ...(op.kind === "error" ? { error: op.message } : {}),
    },
  };
}

/**
 * Widget lines for the open task list, or undefined when nothing is open.
 * Kept short: this renders above the composer on every mutation.
 */
export function renderWidget(state: TaskState): string[] | undefined {
  const open = state.tasks.filter((t) => t.status === "pending" || t.status === "in_progress");
  if (open.length === 0) return undefined;
  const inProgress = open.filter((t) => t.status === "in_progress").length;
  const pending = open.length - inProgress;
  const counts = [
    inProgress ? `${inProgress} in progress` : "",
    pending ? `${pending} pending` : "",
  ]
    .filter(Boolean)
    .join(" · ");
  return [`Todo · ${counts}`, ...open.map(formatTaskLine)];
}

/** Full grouped listing for /todos (includes completed, hides deleted). */
export function renderCommand(state: TaskState): string {
  const visible = state.tasks.filter((t) => t.status !== "deleted");
  if (visible.length === 0) return "No todos yet. Ask the agent to add some!";
  const counts = {
    total: visible.length,
    completed: visible.filter((t) => t.status === "completed").length,
    inProgress: visible.filter((t) => t.status === "in_progress").length,
    pending: visible.filter((t) => t.status === "pending").length,
  };
  const header = [
    counts.completed ? `${counts.completed}/${counts.total} completed` : "",
    counts.inProgress ? `${counts.inProgress} in progress` : "",
    counts.pending ? `${counts.pending} pending` : "",
  ]
    .filter(Boolean)
    .join(" · ");
  return [header, renderGrouped(state)].join("\n");
}