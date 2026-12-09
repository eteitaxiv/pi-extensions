import test from "node:test";
import assert from "node:assert/strict";

import { applyTaskMutation, changesState, isTransitionValid } from "../src/reducer.ts";
import { EMPTY_STATE } from "../src/types.ts";

const fresh = () => ({ tasks: [], nextId: 1 });
const create = (state, params) => applyTaskMutation(state, "create", params);
const update = (state, params) => applyTaskMutation(state, "update", params);

test("create adds a pending task and advances nextId", () => {
  const { state, op } = create(fresh(), { subject: "Write tests" });
  assert.deepEqual(op, { kind: "create", taskIds: [1] });
  assert.deepEqual(state.tasks, [{ id: 1, subject: "Write tests", status: "pending" }]);
  assert.equal(state.nextId, 2);
  assert.equal(changesState(op), true);
});

test("create requires a subject", () => {
  const { state, op } = create(fresh(), {});
  assert.equal(op.kind, "error");
  assert.match(op.message, /subject required/);
  assert.deepEqual(state, EMPTY_STATE);
  assert.equal(changesState(op), false);
});

test("batch create is atomic and rejects sibling blockedBy", () => {
  const ok = create(fresh(), {
    tasks: [{ subject: "A" }, { subject: "B", description: "detail" }],
  });
  assert.deepEqual(ok.op, { kind: "create", taskIds: [1, 2] });
  assert.equal(ok.state.tasks[1].description, "detail");
  assert.equal(ok.state.nextId, 3);

  const bad = create(fresh(), {
    tasks: [{ subject: "A" }, { subject: "B", blockedBy: [1] }],
  });
  assert.equal(bad.op.kind, "error");
  assert.match(bad.op.message, /another item in this batch/);
  assert.deepEqual(bad.state, EMPTY_STATE);
});

test("batch create rejects top-level per-item fields and empty lists", () => {
  assert.match(
    create(fresh(), { tasks: [{ subject: "A" }], owner: "mia" }).op.message,
    /takes owner on each item/,
  );
  assert.match(create(fresh(), { tasks: [] }).op.message, /non-empty/);
  assert.match(create(fresh(), { subject: "A", tasks: [{ subject: "B" }] }).op.message, /not both/);
});

test("create validates blockedBy targets", () => {
  assert.match(create(fresh(), { subject: "A", blockedBy: [9] }).op.message, /#9 not found/);
  const withDeleted = {
    tasks: [{ id: 1, subject: "old", status: "deleted" }],
    nextId: 2,
  };
  assert.match(create(withDeleted, { subject: "A", blockedBy: [1] }).op.message, /#1 is deleted/);
});

test("update changes status and reports the transition", () => {
  const created = create(fresh(), { subject: "A" }).state;
  const { state, op } = update(created, { id: 1, status: "in_progress", activeForm: "doing A" });
  assert.deepEqual(op, {
    kind: "update",
    id: 1,
    fromStatus: "pending",
    toStatus: "in_progress",
    changed: true,
  });
  assert.equal(state.tasks[0].status, "in_progress");
  assert.equal(state.tasks[0].activeForm, "doing A");
});

test("update rejects illegal transitions and unknown ids", () => {
  const created = create(fresh(), { subject: "A" }).state;
  const done = update(created, { id: 1, status: "completed" }).state;
  assert.match(update(done, { id: 1, status: "in_progress" }).op.message, /illegal transition/);
  assert.match(update(created, { id: 99, status: "completed" }).op.message, /#99 not found/);
  assert.match(update(created, { status: "completed" }).op.message, /id required/);
});

test("update requires at least one mutable field", () => {
  const created = create(fresh(), { subject: "A" }).state;
  assert.match(update(created, { id: 1 }).op.message, /at least one mutable field/);
});

test("no-op update is reported as unchanged and does not persist", () => {
  const created = create(fresh(), { subject: "A" }).state;
  const { op } = update(created, { id: 1, subject: "A" });
  assert.equal(op.kind, "update");
  assert.equal(op.changed, false);
  assert.equal(changesState(op), false);
});

test("only one task per owner may be in_progress", () => {
  let state = create(fresh(), { subject: "A" }).state;
  state = create(state, { subject: "B" }).state;
  state = update(state, { id: 1, status: "in_progress" }).state;
  const conflict = update(state, { id: 2, status: "in_progress" });
  assert.equal(conflict.op.kind, "error");
  assert.match(conflict.op.message, /#1 is already in_progress/);
  assert.equal(conflict.state, state, "rejected update leaves state untouched");

  // A different owner may run its own in_progress task.
  const otherOwner = update(state, { id: 2, status: "in_progress", owner: "anvil" });
  assert.equal(otherOwner.op.kind, "update");
  assert.equal(otherOwner.state.tasks[1].status, "in_progress");
});

test("re-marking the same in_progress task is allowed", () => {
  let state = create(fresh(), { subject: "A" }).state;
  state = update(state, { id: 1, status: "in_progress" }).state;
  const again = update(state, { id: 1, activeForm: "still going" });
  assert.equal(again.op.kind, "update");
  assert.equal(again.state.tasks[0].activeForm, "still going");
});

test("blockedBy add/remove merges and rejects cycles and self-blocks", () => {
  let state = create(fresh(), { subject: "A" }).state;
  state = create(state, { subject: "B" }).state;
  state = create(state, { subject: "C" }).state;
  state = update(state, { id: 2, addBlockedBy: [1] }).state;
  state = update(state, { id: 3, addBlockedBy: [2] }).state;
  assert.deepEqual(state.tasks[2].blockedBy, [2]);

  const cycle = update(state, { id: 1, addBlockedBy: [3] });
  assert.equal(cycle.op.kind, "error");
  assert.match(cycle.op.message, /cycle/);

  const self = update(state, { id: 1, addBlockedBy: [1] });
  assert.match(self.op.message, /itself/);

  const removed = update(state, { id: 3, removeBlockedBy: [2] });
  assert.equal(removed.state.tasks[2].blockedBy, undefined);
});

test("metadata merges and null deletes keys", () => {
  let state = create(fresh(), { subject: "A", metadata: { a: 1, b: 2 } }).state;
  state = update(state, { id: 1, metadata: { b: null, c: 3 } }).state;
  assert.deepEqual(state.tasks[0].metadata, { a: 1, c: 3 });
  state = update(state, { id: 1, metadata: { a: null, c: null } }).state;
  assert.equal(state.tasks[0].metadata, undefined);
});

test("list filters by status and hides deleted by default", () => {
  let state = create(fresh(), { subject: "A" }).state;
  state = create(state, { subject: "B" }).state;
  state = update(state, { id: 2, status: "completed" }).state;
  state = applyTaskMutation(state, "delete", { id: 1 }).state;

  const list = applyTaskMutation(state, "list", {});
  assert.deepEqual(list.op, { kind: "list", includeDeleted: false });
  const withDeleted = applyTaskMutation(state, "list", { includeDeleted: true });
  assert.equal(withDeleted.op.includeDeleted, true);
  const filtered = applyTaskMutation(state, "list", { status: "completed" });
  assert.equal(filtered.op.statusFilter, "completed");
});

test("get returns the task and delete tombstones it", () => {
  let state = create(fresh(), { subject: "A" }).state;
  const got = applyTaskMutation(state, "get", { id: 1 });
  assert.equal(got.op.kind, "get");
  assert.equal(got.op.task.subject, "A");

  const deleted = applyTaskMutation(state, "delete", { id: 1 });
  assert.deepEqual(deleted.op, { kind: "delete", id: 1, subject: "A" });
  assert.equal(deleted.state.tasks[0].status, "deleted");
  assert.match(applyTaskMutation(deleted.state, "delete", { id: 1 }).op.message, /already deleted/);
});

test("clear resets tasks and nextId", () => {
  let state = create(fresh(), { subject: "A" }).state;
  const cleared = applyTaskMutation(state, "clear", {});
  assert.deepEqual(cleared.op, { kind: "clear", count: 1 });
  assert.deepEqual(cleared.state, { tasks: [], nextId: 1 });
});

test("transition table matches the documented state machine", () => {
  assert.equal(isTransitionValid("pending", "in_progress"), true);
  assert.equal(isTransitionValid("completed", "pending"), false);
  assert.equal(isTransitionValid("deleted", "pending"), false);
  assert.equal(isTransitionValid("completed", "completed"), true);
});