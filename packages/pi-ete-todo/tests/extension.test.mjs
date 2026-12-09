import test from "node:test";
import assert from "node:assert/strict";

import todoExtension, { STATE_ENTRY_TYPE } from "../index.ts";

function setup(branch = []) {
  const tools = {};
  const commands = {};
  const handlers = {};
  const entries = [];
  const pi = {
    registerTool: (tool) => {
      tools[tool.name] = tool;
    },
    registerCommand: (name, command) => {
      commands[name] = command;
    },
    on: (event, handler) => {
      (handlers[event] ??= []).push(handler);
    },
    appendEntry: (type, data) => entries.push({ type, data }),
  };
  todoExtension(pi);
  const widgets = [];
  const ctx = {
    hasUI: true,
    mode: "rpc",
    ui: {
      setWidget: (key, lines) => widgets.push({ key, lines }),
      notify: () => {},
    },
    sessionManager: { getBranch: () => branch },
  };
  return { tool: tools.todo, commands, handlers, entries, widgets, ctx };
}

test("registers the todo tool and /todos command", () => {
  const { tool, commands } = setup();
  assert.equal(tool.name, "todo");
  assert.ok(commands.todos);
});

test("create persists a snapshot and updates the widget", async () => {
  const { tool, entries, widgets, ctx } = setup();
  const result = await tool.execute("c1", { action: "create", subject: "Write tests" }, undefined, undefined, ctx);
  assert.match(result.content[0].text, /Created #1: Write tests \(pending\)/);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].type, STATE_ENTRY_TYPE);
  assert.equal(entries[0].data.tasks[0].subject, "Write tests");
  assert.deepEqual(widgets.at(-1), {
    key: "pi-ete-todo",
    lines: ["Todo · 1 pending", "○ #1 Write tests"],
  });
});

test("one in_progress per owner is enforced through the tool", async () => {
  const { tool, ctx } = setup();
  await tool.execute("c1", { action: "create", subject: "A" }, undefined, undefined, ctx);
  await tool.execute("c2", { action: "create", subject: "B" }, undefined, undefined, ctx);
  await tool.execute("c3", { action: "update", id: 1, status: "in_progress" }, undefined, undefined, ctx);
  const conflict = await tool.execute(
    "c4",
    { action: "update", id: 2, status: "in_progress" },
    undefined,
    undefined,
    ctx,
  );
  assert.match(conflict.content[0].text, /#1 is already in_progress/);
  assert.equal(conflict.details.error, "#1 is already in_progress; complete or pause it before starting #2");
});

test("list returns the grouped task list", async () => {
  const { tool, ctx } = setup();
  await tool.execute("c1", { action: "create", subject: "A" }, undefined, undefined, ctx);
  await tool.execute("c2", { action: "create", subject: "B" }, undefined, undefined, ctx);
  await tool.execute("c3", { action: "update", id: 1, status: "in_progress" }, undefined, undefined, ctx);
  const list = await tool.execute("c4", { action: "list" }, undefined, undefined, ctx);
  assert.match(list.content[0].text, /── In Progress ──\n◐ #1 A/);
  assert.match(list.content[0].text, /── Pending ──\n○ #2 B/);
});

test("clear empties the widget", async () => {
  const { tool, widgets, ctx } = setup();
  await tool.execute("c1", { action: "create", subject: "A" }, undefined, undefined, ctx);
  await tool.execute("c2", { action: "clear" }, undefined, undefined, ctx);
  assert.deepEqual(widgets.at(-1), { key: "pi-ete-todo", lines: undefined });
});

test("session_start replays the latest snapshot and refreshes the widget", async () => {
  const branch = [
    {
      type: "custom",
      customType: "rpiv-todo-state",
      data: {
        action: "create",
        params: {},
        tasks: [{ id: 1, subject: "legacy", status: "in_progress", activeForm: "working" }],
        nextId: 2,
      },
    },
  ];
  const { handlers, widgets, ctx } = setup(branch);
  for (const handler of handlers.session_start) await handler({}, ctx);
  assert.deepEqual(widgets.at(-1), {
    key: "pi-ete-todo",
    lines: ["Todo · 1 in progress", "◐ #1 legacy (working)"],
  });
});

test("/todos prints plain output headless", async () => {
  const { commands } = setup();
  const lines = [];
  const original = console.log;
  console.log = (line) => lines.push(line);
  try {
    await commands.todos.handler("", { hasUI: false, mode: "print", ui: {} });
  } finally {
    console.log = original;
  }
  assert.deepEqual(lines, ["No todos yet. Ask the agent to add some!"]);
});