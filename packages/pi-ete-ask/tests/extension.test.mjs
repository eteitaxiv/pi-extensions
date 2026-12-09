import test from "node:test";
import assert from "node:assert/strict";

import askExtension, { ASK_ENTRY_TYPE } from "../index.ts";
import { decodeEnvelope, encodeAnswer } from "../src/envelope.ts";

const validParams = {
  questions: [
    {
      header: "Library",
      question: "Which library?",
      options: [
        { label: "date-fns", description: "Small", preview: "PREVIEW" },
        { label: "Luxon", description: "Batteries" },
      ],
    },
  ],
};

function setup() {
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
  askExtension(pi);
  return { tool: tools.ask_user_question, commands, handlers, entries };
}

const headlessCtx = () => ({ hasUI: false, mode: "print", ui: {} });

test("registers the tool as direct so codemode can call it", () => {
  const { tool, commands } = setup();
  assert.equal(tool.name, "ask_user_question");
  assert.equal(tool.exposure, "direct");
  assert.ok(commands["ask-status"]);
});

test("headless calls return unavailable immediately and record the attempt", async () => {
  const { tool, entries } = setup();
  const result = await tool.execute("call-1", validParams, undefined, undefined, headlessCtx());
  assert.equal(result.details.status, "unavailable");
  assert.match(result.content[0].text, /No interactive user is available/);
  assert.deepEqual(entries, [
    { type: ASK_ENTRY_TYPE, data: { questions: validParams.questions, answers: [], status: "unavailable" } },
  ]);
});

test("invalid params return a field-specific error and record it", async () => {
  const { tool, entries } = setup();
  const result = await tool.execute(
    "call-1",
    { questions: [{ header: "H", question: "Q?", options: [{ label: "Other", description: "" }, { label: "B", description: "" }] }] },
    undefined,
    undefined,
    headlessCtx(),
  );
  assert.match(result.content[0].text, /reserved/);
  assert.equal(result.details.error, "reserved_label");
  assert.equal(entries[0].data.error, "reserved_label");
});

test("Lounge envelope path sends one select and decodes the answer", async () => {
  const { tool, entries } = setup();
  const previous = process.env.PI_LOUNGE;
  process.env.PI_LOUNGE = "1";
  try {
    const calls = [];
    const ctx = {
      hasUI: true,
      mode: "rpc",
      ui: {
        select: async (title, options) => {
          calls.push({ title, options });
          return encodeAnswer([
            { questionIndex: 0, question: "Which library?", kind: "option", answer: "date-fns", preview: "PREVIEW" },
          ]);
        },
        input: async () => undefined,
      },
    };
    const result = await tool.execute("call-1", validParams, undefined, undefined, ctx);
    assert.equal(calls.length, 1, "one select for the whole questionnaire");
    assert.deepEqual(decodeEnvelope(calls[0].title), validParams);
    assert.deepEqual(calls[0].options, ["answered", "declined"]);
    assert.equal(result.details.status, "answered");
    assert.equal(result.details.answers[0].answer, "date-fns");
    assert.deepEqual(JSON.parse(result.content[0].text), {
      status: "answered",
      answers: result.details.answers,
    });
    assert.equal(entries[0].data.status, "answered");
  } finally {
    if (previous === undefined) delete process.env.PI_LOUNGE;
    else process.env.PI_LOUNGE = previous;
  }
});

test("envelope decline and arbitrary host text are handled", async () => {
  const { tool } = setup();
  const previous = process.env.PI_LOUNGE;
  process.env.PI_LOUNGE = "1";
  try {
    const decline = await tool.execute("c", validParams, undefined, undefined, {
      hasUI: true,
      mode: "rpc",
      ui: { select: async () => "declined", input: async () => undefined },
    });
    assert.equal(decline.details.status, "declined");

    const custom = await tool.execute("c", validParams, undefined, undefined, {
      hasUI: true,
      mode: "rpc",
      ui: { select: async () => "my own answer", input: async () => undefined },
    });
    assert.deepEqual(custom.details.answers, [
      { questionIndex: 0, question: "Which library?", kind: "custom", answer: "my own answer" },
    ]);
  } finally {
    if (previous === undefined) delete process.env.PI_LOUNGE;
    else process.env.PI_LOUNGE = previous;
  }
});

test("non-Lounge hosts use the sequential fold", async () => {
  const { tool } = setup();
  const previous = process.env.PI_LOUNGE;
  delete process.env.PI_LOUNGE;
  try {
    const result = await tool.execute("c", validParams, undefined, undefined, {
      hasUI: true,
      mode: "rpc",
      ui: { select: async () => "2. Luxon — Batteries", input: async () => undefined },
    });
    assert.equal(result.details.status, "answered");
    assert.equal(result.details.answers[0].answer, "Luxon");
  } finally {
    if (previous !== undefined) process.env.PI_LOUNGE = previous;
  }
});

test("ask-status reports the channel", async () => {
  const { commands } = setup();
  const lines = [];
  const original = console.log;
  console.log = (line) => lines.push(line);
  try {
    await commands["ask-status"].handler("", { hasUI: false, mode: "print", ui: {} });
  } finally {
    console.log = original;
  }
  assert.deepEqual(lines, ["ask_user_question: unavailable (headless)"]);
});