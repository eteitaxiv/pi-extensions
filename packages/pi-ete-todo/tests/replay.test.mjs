import test from "node:test";
import assert from "node:assert/strict";

import { isTaskDetails, replayFromBranch } from "../src/replay.ts";

const details = (tasks, nextId, extra = {}) => ({
  action: "create",
  params: {},
  tasks,
  nextId,
  ...extra,
});

const branch = (entries) => ({ sessionManager: { getBranch: () => entries } });

test("replays the newest pi-ete-todo-state entry", () => {
  const state = replayFromBranch(
    branch([
      { type: "custom", customType: "pi-ete-todo-state", data: details([{ id: 1, subject: "old", status: "pending" }], 2) },
      { type: "custom", customType: "pi-ete-todo-state", data: details([{ id: 1, subject: "new", status: "completed" }], 2) },
    ]),
  );
  assert.equal(state.tasks[0].subject, "new");
  assert.equal(state.tasks[0].status, "completed");
});

test("reads legacy rpiv-todo-state entries", () => {
  const state = replayFromBranch(
    branch([
      {
        type: "custom",
        customType: "rpiv-todo-state",
        data: details([{ id: 7, subject: "legacy", status: "in_progress", activeForm: "working" }], 8),
      },
    ]),
  );
  assert.equal(state.tasks[0].subject, "legacy");
  assert.equal(state.nextId, 8);
});

test("custom entries take precedence over toolResult snapshots", () => {
  const state = replayFromBranch(
    branch([
      {
        type: "message",
        message: {
          role: "toolResult",
          toolName: "todo",
          details: details([{ id: 1, subject: "from result", status: "pending" }], 2),
        },
      },
      {
        type: "custom",
        customType: "pi-ete-todo-state",
        data: details([{ id: 1, subject: "from entry", status: "pending" }], 2),
      },
    ]),
  );
  assert.equal(state.tasks[0].subject, "from entry");
});

test("falls back to toolResult snapshots when no custom entry exists", () => {
  const state = replayFromBranch(
    branch([
      {
        type: "message",
        message: {
          role: "toolResult",
          toolName: "todo",
          details: details([{ id: 3, subject: "result only", status: "pending" }], 4),
        },
      },
    ]),
  );
  assert.equal(state.tasks[0].subject, "result only");
  assert.equal(state.nextId, 4);
});

test("ignores unrelated tools, malformed snapshots, and empty branches", () => {
  const state = replayFromBranch(
    branch([
      { type: "custom", customType: "other", data: details([{ id: 1, subject: "x", status: "pending" }], 2) },
      { type: "message", message: { role: "toolResult", toolName: "read", details: {} } },
      { type: "custom", customType: "pi-ete-todo-state", data: { tasks: [{ id: "bad" }], nextId: 2 } },
    ]),
  );
  assert.deepEqual(state, { tasks: [], nextId: 1 });
});

test("isTaskDetails rejects corrupt snapshots", () => {
  assert.equal(isTaskDetails(details([], 1)), true);
  assert.equal(isTaskDetails({ tasks: [], nextId: "1" }), false);
  assert.equal(isTaskDetails({ tasks: [{ id: 1, subject: "x", status: "nope" }], nextId: 2 }), false);
  assert.equal(isTaskDetails(null), false);
});