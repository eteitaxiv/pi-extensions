/**
 * Pure reducer: (state, action, params) → (state, op).
 *
 * Validation lives here so every caller — tool, command, tests — sees the
 * same rules. The reducer never mutates its input and never touches the
 * session; the caller commits the returned state and persists the snapshot.
 */
import type { Task, TaskAction, TaskMutationParams, TaskState, TaskStatus } from "./types.ts";

export type Op =
  | { kind: "create"; taskIds: number[] }
  | { kind: "update"; id: number; fromStatus: TaskStatus; toStatus: TaskStatus; changed: boolean }
  | { kind: "delete"; id: number; subject: string }
  | { kind: "list"; statusFilter?: TaskStatus; includeDeleted: boolean }
  | { kind: "get"; task: Task }
  | { kind: "clear"; count: number }
  | { kind: "error"; message: string };

export interface ApplyResult {
  state: TaskState;
  op: Op;
}

/** True when the op changed state and therefore needs a persisted snapshot. */
export function changesState(op: Op): boolean {
  switch (op.kind) {
    case "create":
    case "delete":
    case "clear":
      return true;
    case "update":
      return op.changed;
    case "list":
    case "get":
    case "error":
      return false;
  }
}

const VALID_TRANSITIONS: Record<TaskStatus, ReadonlySet<TaskStatus>> = {
  pending: new Set(["in_progress", "completed", "deleted"]),
  in_progress: new Set(["pending", "completed", "deleted"]),
  completed: new Set(["deleted"]),
  deleted: new Set(),
};

export function isTransitionValid(from: TaskStatus, to: TaskStatus): boolean {
  if (from === to) return true;
  return VALID_TRANSITIONS[from].has(to);
}

function errorResult(state: TaskState, message: string): ApplyResult {
  return { state, op: { kind: "error", message } };
}

/** Per-task create fields: on a batch they belong to each `tasks[]` item. */
const BATCH_ITEM_FIELDS = ["description", "activeForm", "blockedBy", "owner", "metadata"] as const;

function asCreateItem(value: unknown): TaskMutationParams | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  return value as TaskMutationParams;
}

function buildCreatedTask(id: number, spec: TaskMutationParams, subject: string): Task {
  const task: Task = { id, subject, status: "pending" };
  if (spec.description) task.description = spec.description;
  if (spec.activeForm) task.activeForm = spec.activeForm;
  if (spec.blockedBy?.length) task.blockedBy = [...spec.blockedBy];
  if (spec.owner) task.owner = spec.owner;
  if (spec.metadata) task.metadata = { ...spec.metadata };
  return task;
}

function validateCreateBlockedBy(
  state: TaskState,
  blockedBy: number[] | undefined,
  siblingIds: ReadonlySet<number>,
): string | undefined {
  if (!blockedBy?.length) return undefined;
  for (const dep of blockedBy) {
    if (siblingIds.has(dep)) {
      return `blockedBy: #${dep} is another item in this batch; create the prerequisite first, then the dependent with blockedBy`;
    }
    const depTask = state.tasks.find((t) => t.id === dep);
    if (!depTask) return `blockedBy: #${dep} not found`;
    if (depTask.status === "deleted") return `blockedBy: #${dep} is deleted`;
  }
  return undefined;
}

/** Would adding `blockedBy` to `taskId` close a cycle in the dependency graph? */
function createsCycle(tasks: Task[], taskId: number, blockedBy: number[]): boolean {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const seen = new Set<number>();
  const stack = [...blockedBy];
  while (stack.length) {
    const id = stack.pop()!;
    if (id === taskId) return true;
    if (seen.has(id)) continue;
    seen.add(id);
    const next = byId.get(id)?.blockedBy;
    if (next?.length) stack.push(...next);
  }
  return false;
}

function sameNumberList(a: number[] | undefined, b: number[] | undefined): boolean {
  const x = a ?? [];
  const y = b ?? [];
  return x.length === y.length && x.every((v, i) => v === y[i]);
}

function sameRecord(a: Record<string, unknown> | undefined, b: Record<string, unknown> | undefined): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

function taskChanged(before: Task, after: Task): boolean {
  return (
    before.subject !== after.subject ||
    before.status !== after.status ||
    before.description !== after.description ||
    before.activeForm !== after.activeForm ||
    before.owner !== after.owner ||
    !sameNumberList(before.blockedBy, after.blockedBy) ||
    !sameRecord(before.metadata, after.metadata)
  );
}

/**
 * At most one task per owner may be in_progress. Owners are compared as
 * strings, with an absent owner treated as the shared default owner.
 */
function inProgressConflict(state: TaskState, taskId: number, owner: string | undefined): Task | undefined {
  const key = owner ?? "";
  return state.tasks.find((t) => t.id !== taskId && t.status === "in_progress" && (t.owner ?? "") === key);
}

export function applyTaskMutation(
  state: TaskState,
  action: TaskAction,
  params: TaskMutationParams,
): ApplyResult {
  switch (action) {
    case "create": {
      const batch = params.tasks;

      if (Array.isArray(batch) && params.subject !== undefined) {
        return errorResult(state, "create requires subject or tasks[], not both");
      }

      if (Array.isArray(batch)) {
        const topLevel = BATCH_ITEM_FIELDS.filter((field) => params[field] !== undefined);
        if (topLevel.length) {
          return errorResult(
            state,
            `create with tasks[] takes ${topLevel.join(", ")} on each item, not at the top level`,
          );
        }
        if (batch.length === 0) return errorResult(state, "tasks[] must be non-empty");
        const items: Array<{ spec: TaskMutationParams; subject: string }> = [];
        for (let i = 0; i < batch.length; i++) {
          const spec = asCreateItem(batch[i]);
          const subject = spec?.subject;
          if (!spec || !subject?.trim()) {
            return errorResult(state, `tasks[${i}]: subject required for create`);
          }
          items.push({ spec, subject });
        }
        const siblingIds = new Set(items.map((_, i) => state.nextId + i));
        for (const item of items) {
          const blockedError = validateCreateBlockedBy(state, item.spec.blockedBy, siblingIds);
          if (blockedError) return errorResult(state, blockedError);
        }
        const created = items.map((item, i) => buildCreatedTask(state.nextId + i, item.spec, item.subject));
        return {
          state: { tasks: [...state.tasks, ...created], nextId: state.nextId + created.length },
          op: { kind: "create", taskIds: created.map((t) => t.id) },
        };
      }

      if (!params.subject?.trim()) return errorResult(state, "subject required for create");
      const blockedError = validateCreateBlockedBy(state, params.blockedBy, new Set());
      if (blockedError) return errorResult(state, blockedError);
      const newTask = buildCreatedTask(state.nextId, params, params.subject);
      return {
        state: { tasks: [...state.tasks, newTask], nextId: state.nextId + 1 },
        op: { kind: "create", taskIds: [newTask.id] },
      };
    }

    case "update": {
      if (params.id === undefined) return errorResult(state, "id required for update");
      const idx = state.tasks.findIndex((t) => t.id === params.id);
      if (idx === -1) return errorResult(state, `#${params.id} not found`);
      const current = state.tasks[idx];

      const hasMutation =
        params.subject !== undefined ||
        params.description !== undefined ||
        params.activeForm !== undefined ||
        params.status !== undefined ||
        params.owner !== undefined ||
        params.metadata !== undefined ||
        (params.addBlockedBy && params.addBlockedBy.length > 0) ||
        (params.removeBlockedBy && params.removeBlockedBy.length > 0);
      if (!hasMutation) {
        return errorResult(
          state,
          "update requires at least one mutable field: subject, description, activeForm, status, owner, metadata, addBlockedBy, or removeBlockedBy",
        );
      }

      let newStatus = current.status;
      if (params.status !== undefined) {
        if (!isTransitionValid(current.status, params.status)) {
          return errorResult(state, `illegal transition ${current.status} → ${params.status}`);
        }
        newStatus = params.status;
      }

      let newBlockedBy = current.blockedBy ? [...current.blockedBy] : [];
      if (params.removeBlockedBy?.length) {
        const toRemove = new Set(params.removeBlockedBy);
        newBlockedBy = newBlockedBy.filter((dep) => !toRemove.has(dep));
      }
      if (params.addBlockedBy?.length) {
        for (const dep of params.addBlockedBy) {
          if (dep === current.id) return errorResult(state, `cannot block #${current.id} on itself`);
          const depTask = state.tasks.find((t) => t.id === dep);
          if (!depTask) return errorResult(state, `addBlockedBy: #${dep} not found`);
          if (depTask.status === "deleted") return errorResult(state, `addBlockedBy: #${dep} is deleted`);
          if (!newBlockedBy.includes(dep)) newBlockedBy.push(dep);
        }
        if (createsCycle(state.tasks, current.id, newBlockedBy)) {
          return errorResult(state, "addBlockedBy would create a cycle in the blockedBy graph");
        }
      }

      let newMetadata = current.metadata;
      if (params.metadata !== undefined) {
        const merged: Record<string, unknown> = { ...(current.metadata ?? {}) };
        for (const [k, v] of Object.entries(params.metadata)) {
          if (v === null) delete merged[k];
          else merged[k] = v;
        }
        newMetadata = Object.keys(merged).length ? merged : undefined;
      }

      const updated: Task = { ...current, status: newStatus };
      if (params.subject !== undefined) updated.subject = params.subject;
      if (params.description !== undefined) updated.description = params.description;
      if (params.activeForm !== undefined) updated.activeForm = params.activeForm;
      if (params.owner !== undefined) updated.owner = params.owner;
      if (newBlockedBy.length) updated.blockedBy = newBlockedBy;
      else delete updated.blockedBy;
      if (newMetadata === undefined) delete updated.metadata;
      else updated.metadata = newMetadata;

      // Enforce one in_progress task per owner. A no-op update of a task that
      // is already in_progress is fine; starting a different task is not.
      if (updated.status === "in_progress") {
        const conflict = inProgressConflict(state, updated.id, updated.owner);
        if (conflict) {
          const who = updated.owner ? ` for owner "${updated.owner}"` : "";
          return errorResult(
            state,
            `#${conflict.id} is already in_progress${who}; complete or pause it before starting #${updated.id}`,
          );
        }
      }

      const newTasks = [...state.tasks];
      newTasks[idx] = updated;
      return {
        state: { tasks: newTasks, nextId: state.nextId },
        op: {
          kind: "update",
          id: updated.id,
          fromStatus: current.status,
          toStatus: newStatus,
          changed: taskChanged(current, updated),
        },
      };
    }

    case "list":
      return {
        state,
        op: {
          kind: "list",
          includeDeleted: params.includeDeleted === true,
          ...(params.status !== undefined ? { statusFilter: params.status } : {}),
        },
      };

    case "get": {
      if (params.id === undefined) return errorResult(state, "id required for get");
      const task = state.tasks.find((t) => t.id === params.id);
      if (!task) return errorResult(state, `#${params.id} not found`);
      return { state, op: { kind: "get", task } };
    }

    case "delete": {
      if (params.id === undefined) return errorResult(state, "id required for delete");
      const idx = state.tasks.findIndex((t) => t.id === params.id);
      if (idx === -1) return errorResult(state, `#${params.id} not found`);
      const current = state.tasks[idx];
      if (current.status === "deleted") return errorResult(state, `#${current.id} is already deleted`);
      const updated: Task = { ...current, status: "deleted" };
      const newTasks = [...state.tasks];
      newTasks[idx] = updated;
      return {
        state: { tasks: newTasks, nextId: state.nextId },
        op: { kind: "delete", id: updated.id, subject: updated.subject },
      };
    }

    case "clear": {
      const count = state.tasks.length;
      return {
        state: { tasks: [], nextId: 1 },
        op: { kind: "clear", count },
      };
    }
  }
}