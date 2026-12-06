import test from "node:test";
import assert from "node:assert/strict";

import { type ChildState, buildChildArgs, emptyUsage, reduceJsonLine, renderPinnedTask, FALLBACK_EXCLUDED_TOOLS } from "../src/child.ts";
import type { AgentDef } from "../src/agents.ts";

const agent = (patch: Partial<AgentDef> = {}): AgentDef => ({
  name: "quill",
  label: "Quill",
  description: "Writes essays",
  systemPrompt: "You are Quill.",
  outputMaxBytes: 16_000,
  sourcePath: "/synthetic/agents/quill.md",
  ...patch,
});

const FIXED_FLAGS = ["--mode", "json", "-p", "--no-session", "--no-skills", "--no-prompt-templates", "--no-context-files", "--no-mcp"];

test("buildChildArgs keeps the fixed isolation flags and the explicit tool allowlist", () => {
  const args = buildChildArgs(agent({ tools: ["read", "write"] }), {});
  assert.deepEqual(args.slice(0, FIXED_FLAGS.length), FIXED_FLAGS);
  assert.deepEqual(args.slice(FIXED_FLAGS.length), ["--tools", "read,write", "--system-prompt", "You are Quill."]);
});

test("buildChildArgs inherits the parent tools minus delegation tools and its own name, or disables tools when nothing is left", () => {
  const defaults = { tools: ["read", "subagent", "compress", "quill", "write"] };
  const args = buildChildArgs(agent(), defaults);
  assert.deepEqual(args.slice(FIXED_FLAGS.length), ["--tools", "read,write", "--system-prompt", "You are Quill."]);
  assert.deepEqual(FALLBACK_EXCLUDED_TOOLS, ["subagent", "compress"]);

  // Without parent tool information the child keeps Pi's default tools.
  const uninformed = buildChildArgs(agent(), {}).slice(FIXED_FLAGS.length);
  assert.deepEqual(uninformed, ["--system-prompt", "You are Quill."]);

  assert.equal(buildChildArgs(agent(), { tools: [] }).includes("--no-tools"), true);
  assert.equal(buildChildArgs(agent(), { tools: ["subagent"] }).includes("--no-tools"), true);
  assert.equal(buildChildArgs(agent({ tools: [] }), { tools: ["read"] }).includes("--no-tools"), true);
});

test("buildChildArgs prefers definition overrides over session defaults and omits absent values", () => {
  const inherited = buildChildArgs(agent(), { model: "provider/default", thinking: "medium" });
  assert.deepEqual(inherited.slice(FIXED_FLAGS.length), ["--model", "provider/default", "--thinking", "medium", "--system-prompt", "You are Quill."]);

  const overridden = buildChildArgs(agent({ model: "provider/own", thinking: "high" }), { model: "provider/default", thinking: "medium" });
  assert.deepEqual(overridden.slice(FIXED_FLAGS.length), ["--model", "provider/own", "--thinking", "high", "--system-prompt", "You are Quill."]);

  assert.equal(buildChildArgs(agent(), {}).some((arg) => arg === "--model" || arg === "--thinking"), false);
});

test("reduceJsonLine accumulates text deltas and lets the final assistant message win", () => {
  const state: ChildState = { output: "", usage: emptyUsage() };
  reduceJsonLine(state, JSON.stringify({ type: "message_start", message: { role: "assistant" } }));
  reduceJsonLine(state, JSON.stringify({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "Hel" } }));
  reduceJsonLine(state, JSON.stringify({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "lo" } }));
  reduceJsonLine(state, JSON.stringify({ type: "message_update", assistantMessageEvent: { type: "thinking_delta", delta: "ignored" } }));
  assert.equal(state.output, "Hello");

  reduceJsonLine(state, JSON.stringify({
    type: "message_end",
    message: { role: "assistant", content: [{ type: "text", text: "Final" }, { type: "text", text: "answer" }], model: "provider/model-id", stopReason: "stop" },
  }));
  assert.equal(state.output, "Final\nanswer");
  assert.equal(state.model, "provider/model-id");
  assert.equal(state.stopReason, "stop");
});

test("reduceJsonLine resets assistant state, records errors, and sums usage from assistant and tool results only", () => {
  const state: ChildState = { output: "", usage: emptyUsage() };
  reduceJsonLine(state, JSON.stringify({
    type: "message_end",
    message: { role: "assistant", stopReason: "error", errorMessage: "HTTP 500", usage: { input: 10, output: 5, totalTokens: 15, cost: { total: 0.5 } } },
  }));
  assert.equal(state.stopReason, "error");
  assert.equal(state.errorMessage, "HTTP 500");
  assert.equal(state.usage.input, 10);
  assert.equal(state.usage.output, 5);
  assert.equal(state.usage.totalTokens, 15);
  assert.equal(state.usage.cost.total, 0.5);

  reduceJsonLine(state, JSON.stringify({ type: "message_start", message: { role: "assistant" } }));
  assert.equal(state.stopReason, undefined);
  assert.equal(state.errorMessage, undefined);

  reduceJsonLine(state, JSON.stringify({ type: "message_end", message: { role: "toolResult", usage: { input: 7, output: "bad", cacheRead: 2 } } }));
  reduceJsonLine(state, JSON.stringify({ type: "message_end", message: { role: "user", usage: { input: 1000 } } }));
  reduceJsonLine(state, JSON.stringify({ type: "agent_end" }));
  assert.equal(state.usage.input, 17);
  assert.equal(state.usage.output, 5);
  assert.equal(state.usage.cacheRead, 2);
  assert.equal(state.usage.cacheWrite, 0);
});

test("reduceJsonLine rejects malformed or non-object lines", () => {
  const state: ChildState = { output: "", usage: emptyUsage() };
  assert.throws(() => reduceJsonLine(state, "not json"), /invalid child JSONL/);
  assert.throws(() => reduceJsonLine(state, "[1,2]"), /invalid child JSONL: child event must be an object/);
  assert.throws(() => reduceJsonLine(state, JSON.stringify({ type: "message_end", message: "text" })), /child message must be an object/);
});

test("renderPinnedTask wraps the label and task to the renderer width", () => {
  assert.deepEqual(renderPinnedTask("Quill", 80, "Explain tides"), ["Quill", "Task: Explain tides"]);
  assert.deepEqual(renderPinnedTask("Quill", 80, ""), ["Quill"]);
  assert.deepEqual(renderPinnedTask("Quill", 6, "abcdef gh"), ["Quill", "Task: ", "abcdef", " gh"]);
  assert.deepEqual(renderPinnedTask("Quill", 0, "x"), []);
});
