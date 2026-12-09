import test from "node:test";
import assert from "node:assert/strict";

import { applyTaskMutation } from "../src/reducer.ts";
import {
  buildToolResult,
  formatContent,
  formatTaskLine,
  renderCommand,
  renderGrouped,
  renderWidget,
  sanitizeTerminalText,
} from "../src/render.ts";

const stateWith = () => {
  let state = { tasks: [], nextId: 1 };
  state = applyTaskMutation(state, "create", { subject: "Research" }).state;
  state = applyTaskMutation(state, "create", { subject: "Implement", blockedBy: [1] }).state;
  state = applyTaskMutation(state, "create", { subject: "Ship" }).state;
  state = applyTaskMutation(state, "update", { id: 1, status: "in_progress", activeForm: "researching" }).state;
  state = applyTaskMutation(state, "update", { id: 3, status: "completed" }).state;
  return state;
};

test("formatTaskLine shows status, id, subject, activeForm and blockers", () => {
  const state = stateWith();
  assert.equal(formatTaskLine(state.tasks[0]), "◐ #1 Research (researching)");
  assert.equal(formatTaskLine(state.tasks[1]), "○ #2 Implement ⛓ #1");
  assert.equal(formatTaskLine(state.tasks[2]), "✓ #3 Ship");
});

test("renderGrouped orders in_progress, pending, completed and hides deleted", () => {
  const state = stateWith();
  const text = renderGrouped(state);
  assert.match(text, /── In Progress ──\n◐ #1 Research/);
  assert.match(text, /── Pending ──\n○ #2 Implement/);
  assert.match(text, /── Completed ──\n✓ #3 Ship/);
  assert.ok(text.indexOf("In Progress") < text.indexOf("Pending"));
  assert.ok(text.indexOf("Pending") < text.indexOf("Completed"));

  const deleted = applyTaskMutation(state, "delete", { id: 3 }).state;
  assert.doesNotMatch(renderGrouped(deleted), /Ship/);
  assert.match(renderGrouped(deleted, { includeDeleted: true }), /── Deleted ──\n✗ #3 Ship/);
});

test("renderGrouped reports an empty list", () => {
  assert.equal(renderGrouped({ tasks: [], nextId: 1 }), "No tasks");
});

test("formatContent covers every op", () => {
  const state = stateWith();
  const create = applyTaskMutation({ tasks: [], nextId: 1 }, "create", { subject: "A" });
  assert.equal(formatContent(create.op, create.state), "Created #1: A (pending)");

  let two = { tasks: [], nextId: 1 };
  two = applyTaskMutation(two, "create", { subject: "A" }).state;
  two = applyTaskMutation(two, "create", { subject: "B" }).state;
  const update = applyTaskMutation(two, "update", { id: 2, status: "in_progress" });
  assert.equal(formatContent(update.op, update.state), "Updated #2 (pending → in_progress)");

  const noop = applyTaskMutation(state, "update", { id: 2, subject: "Implement" });
  assert.match(formatContent(noop.op, noop.state), /No change: #2/);

  const del = applyTaskMutation(state, "delete", { id: 2 });
  assert.equal(formatContent(del.op, del.state), "Deleted #2: Implement");

  const clear = applyTaskMutation(state, "clear", {});
  assert.equal(formatContent(clear.op, clear.state), "Cleared 3 tasks");

  const get = applyTaskMutation(state, "get", { id: 2 });
  assert.match(formatContent(get.op, get.state), /#2 \[pending\] Implement\n {2}blockedBy: #1/);

  const error = applyTaskMutation(state, "get", { id: 99 });
  assert.equal(formatContent(error.op, error.state), "Error: #99 not found");
});

test("buildToolResult carries the replay snapshot in details", () => {
  const state = stateWith();
  const result = buildToolResult("list", {}, state, { kind: "list", includeDeleted: false });
  assert.equal(result.content[0].type, "text");
  assert.match(result.content[0].text, /In Progress/);
  assert.equal(result.details.action, "list");
  assert.equal(result.details.tasks.length, 3);
  assert.equal(result.details.nextId, 4);
  assert.equal(result.details.error, undefined);
});

test("renderWidget lists open tasks and clears when nothing is open", () => {
  const state = stateWith();
  const lines = renderWidget(state);
  assert.deepEqual(lines, [
    "Todo · 1 in progress · 1 pending",
    "◐ #1 Research (researching)",
    "○ #2 Implement ⛓ #1",
  ]);

  let done = { tasks: [], nextId: 1 };
  done = applyTaskMutation(done, "create", { subject: "A" }).state;
  done = applyTaskMutation(done, "update", { id: 1, status: "completed" }).state;
  assert.equal(renderWidget(done), undefined);
});

test("renderCommand summarizes counts and groups", () => {
  const text = renderCommand(stateWith());
  assert.match(text, /^1\/3 completed · 1 in progress · 1 pending/);
  assert.match(text, /── In Progress ──/);
  assert.equal(renderCommand({ tasks: [], nextId: 1 }), "No todos yet. Ask the agent to add some!");
});

test("sanitizeTerminalText removes escapes, control bytes and bidi controls", () => {
  assert.equal(sanitizeTerminalText("a\u001b[31mb\u001b[0m"), "ab");
  assert.equal(sanitizeTerminalText("line\nbreak\ttab"), "line break tab");
  assert.equal(sanitizeTerminalText("x\u202Ey"), "xy");
});