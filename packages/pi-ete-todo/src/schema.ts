/**
 * TypeBox parameter schema for the `todo` tool.
 *
 * Field names, limits, and descriptions mirror the tool the model already
 * knows; the descriptions are prompt copy, so keep them accurate.
 */
import { type Static, type TUnsafe, Type } from "typebox";

/** `{ type: "string", enum }` — the form providers accept for string enums. */
function StringEnum<const T extends readonly string[]>(
  values: T,
  options?: { description?: string },
): TUnsafe<T[number]> {
  return Type.Unsafe<T[number]>({ type: "string", enum: values, ...options });
}

const CreateTaskInputSchema = Type.Object({
  subject: Type.String({ description: "Task subject line" }),
  description: Type.Optional(Type.String({ description: "Long-form task description" })),
  activeForm: Type.Optional(
    Type.String({
      description: "Present-continuous spinner label shown while status is in_progress (e.g. 'writing tests')",
    }),
  ),
  blockedBy: Type.Optional(
    Type.Array(Type.Number(), {
      description:
        "Existing task ids this item waits on. Cannot name another item in this same batch; create the prerequisite first, then the dependent with blockedBy.",
    }),
  ),
  owner: Type.Optional(Type.String({ description: "Agent/owner assigned to this task" })),
  metadata: Type.Optional(
    Type.Record(Type.String(), Type.Unknown(), {
      description: "Arbitrary metadata",
    }),
  ),
});

export const TodoParamsSchema = Type.Object({
  action: StringEnum(["create", "update", "list", "get", "delete", "clear"] as const, {
    description:
      "Required in every call — the operation to perform: create (one task by subject, or several with tasks[]), update (change an existing task by id), list, get (one task by id), delete (tombstone by id), clear (reset all).",
  }),
  subject: Type.Optional(
    Type.String({
      description: "Task subject line (required for create unless tasks[] is set)",
    }),
  ),
  description: Type.Optional(Type.String({ description: "Long-form task description" })),
  activeForm: Type.Optional(
    Type.String({
      description: "Present-continuous spinner label shown while status is in_progress (e.g. 'writing tests')",
    }),
  ),
  status: Type.Optional(
    StringEnum(["pending", "in_progress", "completed", "deleted"] as const, {
      description:
        "Set this task's status (update): one of pending, in_progress, completed, deleted. When action is list, filters returned tasks by this status.",
    }),
  ),
  blockedBy: Type.Optional(
    Type.Array(Type.Number(), {
      description: "Initial blockedBy ids (create only)",
    }),
  ),
  addBlockedBy: Type.Optional(
    Type.Array(Type.Number(), {
      description: "Task ids to add to blockedBy (update only, additive merge)",
    }),
  ),
  removeBlockedBy: Type.Optional(
    Type.Array(Type.Number(), {
      description: "Task ids to remove from blockedBy (update only, additive merge)",
    }),
  ),
  owner: Type.Optional(Type.String({ description: "Agent/owner assigned to this task" })),
  metadata: Type.Optional(
    Type.Record(Type.String(), Type.Unknown(), {
      description: "Arbitrary metadata; pass null value for a key to delete that key on update",
    }),
  ),
  id: Type.Optional(
    Type.Number({
      description: "Task id (required for update, get, delete)",
    }),
  ),
  includeDeleted: Type.Optional(
    Type.Boolean({
      description: "If true, list action returns deleted (tombstoned) tasks as well. Default: false.",
    }),
  ),
  tasks: Type.Optional(
    Type.Array(CreateTaskInputSchema, {
      description:
        "Batch create: independent tasks in one call, one-of with subject. The whole list is validated then committed together. Items cannot blockedBy each other; create the prerequisite first, then the dependent with blockedBy.",
    }),
  ),
});

export type TodoParams = Static<typeof TodoParamsSchema>;

/**
 * Undo double-encoded `tasks[]` arguments before schema validation. Some
 * tool-call parsers emit nested structures as JSON strings; only a string in
 * an array/object position is decoded, and only when it parses to the
 * expected shape.
 */
export function prepareTodoArguments(args: unknown): TodoParams {
  if (!isRecord(args) || args.tasks === undefined) return args as TodoParams;
  const tasks = decodeArray(args.tasks);
  if (!Array.isArray(tasks)) return args as TodoParams;
  const decoded = tasks.map(decodeObject);
  if (tasks === args.tasks && decoded.every((item, i) => item === tasks[i])) return args as TodoParams;
  return { ...args, tasks: decoded } as unknown as TodoParams;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function decodeArray(value: unknown): unknown {
  const parsed = typeof value === "string" ? parseJson(value) : value;
  return Array.isArray(parsed) ? parsed : value;
}

function decodeObject(value: unknown): unknown {
  const parsed = typeof value === "string" ? parseJson(value) : value;
  return isRecord(parsed) ? parsed : value;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}