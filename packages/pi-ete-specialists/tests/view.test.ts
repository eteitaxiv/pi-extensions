import test from "node:test";
import assert from "node:assert/strict";

import type { AgentDef } from "../src/agents.ts";
import { SpecialistsOverlay } from "../src/view.ts";

const agent = (patch: Partial<AgentDef>): AgentDef => ({
  name: "quill",
  label: "Quill",
  description: "Writes essays",
  systemPrompt: "You are Quill.",
  tools: ["read", "write"],
  outputMaxBytes: 16_000,
  sourcePath: "/synthetic/agents/quill.md",
  ...patch,
});

const quill = agent({});
const anvil = agent({
  name: "anvil",
  label: "Anvil",
  description: "Makes changes",
  tools: undefined,
  model: "provider/model-id",
  thinking: "high",
  systemPrompt: Array.from({ length: 60 }, (_, index) => `line-${index}`).join("\n"),
  sourcePath: "/synthetic/agents/anvil.md",
});

const plain = (text: string): string => text.replace(/\u001B\[[0-9;]*m/g, "");

function fixture(initialName?: string) {
  const results: null[] = [];
  const overlay = new SpecialistsOverlay([quill, anvil], (result) => results.push(result), initialName);
  return { overlay, results, render: () => overlay.render(80).map(plain) };
}

test("the list shows the roster and enter opens the selected prompt; escape backs out and then quits", () => {
  const { overlay, results, render } = fixture();
  let lines = render();
  assert.match(lines[0], /Specialists — 2 installed/);
  assert.ok(lines.some((line) => /❯ quill {5}Writes essays/.test(line)));
  assert.ok(lines.some((line) => / {2}anvil {5}Makes changes/.test(line)));

  overlay.handleInput("\r");
  lines = render();
  assert.match(lines[0], /❮ quill ❯/);
  assert.equal(lines[1], "tools: read, write · model: inherits session · cap: 16 KB · 0.0 KB prompt");
  assert.equal(lines[2], "source: /synthetic/agents/quill.md");
  assert.ok(lines.includes("  You are Quill."));

  overlay.handleInput("\x1b");
  assert.match(render()[0], /Specialists — 2 installed/);
  assert.deepEqual(results, []);

  overlay.handleInput("\x1b");
  assert.deepEqual(results, [null]);
});

test("an initial name opens that prompt directly, case-insensitively, and shows its overrides", () => {
  const { render } = fixture("ANVIL");
  const lines = render();
  assert.match(lines[0], /❮ anvil ❯/);
  assert.match(lines[1], /^tools: \(inherits parent\) · model: provider\/model-id · thinking: high · cap: 16 /);
  assert.ok(lines[1].endsWith("…"), "the meta line is ellipsized at the overlay width");

  const unknown = fixture("oracle");
  assert.match(unknown.render()[0], /Specialists — 2 installed/);
});

test("list navigation moves, jumps to the ends, and clamps at the roster bounds", () => {
  const { overlay, render } = fixture();
  const selected = (): string => render().find((line) => line.startsWith("❯")) ?? "";

  assert.match(selected(), /❯ quill/);
  overlay.handleInput("k");
  assert.match(selected(), /❯ quill/);
  overlay.handleInput("\x1b[A");
  assert.match(selected(), /❯ quill/);
  overlay.handleInput("j");
  assert.match(selected(), /❯ anvil/);
  overlay.handleInput("j");
  overlay.handleInput("\x1b[B");
  assert.match(selected(), /❯ anvil/);
  overlay.handleInput("g");
  assert.match(selected(), /❯ quill/);
  overlay.handleInput("G");
  assert.match(selected(), /❯ anvil/);
});

test("prompt view scrolls by line and by page within the wrapped prompt and reports its position", () => {
  const { overlay, render } = fixture("anvil");
  const body = (): string[] => render().slice(4, 22);
  const footer = (): string => render()[render().length - 1];

  assert.equal(body()[0], "  line-0");
  assert.match(footer(), /18\/60$/);

  overlay.handleInput("j");
  assert.equal(body()[0], "  line-1");

  overlay.handleInput("\x1b[6~");
  overlay.handleInput("\x1b[6~");
  assert.equal(body()[0], "  line-37");
  assert.match(footer(), /55\/60$/);

  overlay.handleInput("G");
  assert.equal(body()[0], "  line-42");
  assert.match(footer(), /60\/60$/);

  overlay.handleInput("\x1b[5~");
  assert.equal(body()[0], "  line-24");

  overlay.handleInput("g");
  assert.equal(body()[0], "  line-0");
  overlay.handleInput("k");
  assert.equal(body()[0], "  line-0");
});

test("backspace and q return from the prompt to the list; q quits from the list", () => {
  const first = fixture("anvil");
  first.overlay.handleInput("\x7f");
  assert.match(first.render()[0], /Specialists — 2 installed/);
  assert.deepEqual(first.results, []);

  const second = fixture("quill");
  second.overlay.handleInput("q");
  assert.match(second.render()[0], /Specialists — 2 installed/);
  assert.deepEqual(second.results, []);
  second.overlay.handleInput("q");
  assert.deepEqual(second.results, [null]);
});
