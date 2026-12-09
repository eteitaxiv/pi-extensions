/**
 * Public domain types and persistence keys for pi-ete-todo.
 *
 * The tool name `todo` and the state entry type are persistence keys: they
 * are written into session files and must not be renamed. The legacy
 * `rpiv-todo-state` entry type is still read so sessions created by the
 * third-party tool keep their task list after migration.
 */

export const TOOL_NAME = "todo";
export const TOOL_LABEL = "Todo";
export const COMMAND_NAME = "todos";
export const STATE_ENTRY_TYPE = "pi-ete-todo-state";
export const LEGACY_STATE_ENTRY_TYPE = "rpiv-todo-state";
export const WIDGET_KEY = "pi-ete-todo";

export type TaskStatus = "pending" | "in_progress" | "completed" | "deleted";
export type TaskAction = "create" | "update" | "list" | "get" | "delete" | "clear";

export interface Task {
  id: number;
  subject: string;
  description?: string;
  activeForm?: string;
  status: TaskStatus;
  blockedBy?: number[];
  owner?: string;
  metadata?: Record<string, unknown>;
}

export interface TaskState {
  tasks: Task[];
  nextId: number;
}

export const EMPTY_STATE: TaskState = { tasks: [], nextId: 1 };

/** One item in a batch `create` `tasks[]` payload. */
export interface CreateTaskInput {
  subject: string;
  description?: string;
  activeForm?: string;
  blockedBy?: number[];
  owner?: string;
  metadata?: Record<string, unknown>;
}

/** Open-shape input bag accepted by the reducer. */
export interface TaskMutationParams {
  [key: string]: unknown;
  subject?: string;
  description?: string;
  activeForm?: string;
  status?: TaskStatus;
  blockedBy?: number[];
  addBlockedBy?: number[];
  removeBlockedBy?: number[];
  owner?: string;
  metadata?: Record<string, unknown>;
  id?: number;
  includeDeleted?: boolean;
  tasks?: CreateTaskInput[];
}

/**
 * Persistence + replay snapshot. Every state-changing call returns this
 * shape under `details` and appends it as a custom entry.
 */
export interface TaskDetails {
  action: TaskAction;
  params: Record<string, unknown>;
  tasks: Task[];
  nextId: number;
  error?: string;
}