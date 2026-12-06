/**
 * Tests for the before_agent_start system-prompt injection.
 * Runs against a throwaway directory via KNOWLEDGE_DIR.
 *   node tests/prompt-inject.mjs
 */
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";

process.env.KNOWLEDGE_DIR = await mkdtemp(path.join(tmpdir(), "knowledge-inject-"));

const mod = await import("../index.ts");
const handlers = {};
const pi = {
  registerTool: () => {},
  registerCommand: () => {},
  on: (event, handler) => {
    handlers[event] = handler;
  },
  sendUserMessage: () => {},
};
mod.default(pi);

let passed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ok - ${name}`);
  } catch (err) {
    console.error(`  FAIL - ${name}`);
    console.error(err);
    process.exitCode = 1;
  }
}

const runAgent = async () => {
  const event = {
    type: "before_agent_start",
    systemPrompt: "",
    systemPromptOptions: { sections: {} },
  };
  await handlers.before_agent_start(event);
  return event.systemPromptOptions.sections;
};

await test("before_agent_start handler registered", async () => {
  assert.ok(typeof handlers.before_agent_start === "function");
});

await test("injects knowledge_tree section for empty base", async () => {
  const sections = await runAgent();
  assert.ok(sections.knowledge_tree, "section present");
  assert.ok(
    sections.knowledge_tree.includes("Knowledge base is empty"),
    "mentions empty base",
  );
});

await test("injects live tree with paths, budgets, and instructions", async () => {
  await mkdir(path.join(process.env.KNOWLEDGE_DIR, "self-hosting"), {
    recursive: true,
  });
  await writeFile(
    path.join(process.env.KNOWLEDGE_DIR, "self-hosting", "hel.md"),
    "# hel\nSome stable facts about hel.\n",
  );
  const sections = await runAgent();
  const tree = sections.knowledge_tree;
  assert.ok(tree.includes("self-hosting"), "lists the category");
  assert.ok(tree.includes("hel.md"), "lists the file");
  assert.ok(tree.includes("— hel"), "includes the file title");
  assert.ok(tree.includes("1000"), "mentions the word cap");
  assert.ok(tree.includes("knowledge_read"), "read instruction present");
  assert.ok(tree.includes("knowledge_write"), "write-back instruction present");
});

await test("tree changes are reflected on the next run", async () => {
  await writeFile(
    path.join(process.env.KNOWLEDGE_DIR, "self-hosting", "usenet.md"),
    "# Usenet\nStack notes.\n",
  );
  const sections = await runAgent();
  assert.ok(
    sections.knowledge_tree.includes("usenet.md"),
    "new file appears immediately",
  );
});

await rm(process.env.KNOWLEDGE_DIR, { recursive: true, force: true });
console.log(`\n${passed} tests passed`);
