import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

import { loadProfile, substituteVariables, timeVariables } from "../src/variables.ts";

const temp = mkdtempSync(join(tmpdir(), "pi-ete-variables-"));
test.after(() => rmSync(temp, { recursive: true, force: true }));

test("substitution replaces known variables and preserves unknown placeholders", () => {
  assert.equal(
    substituteVariables("Hello {{USER_NAME}}; keep {{UNKNOWN}} and {{USER_NAME}}.", { USER_NAME: "Ada" }),
    "Hello Ada; keep {{UNKNOWN}} and Ada.",
  );
});

test("profile loading accepts primitives and rejects nested values", () => {
  const path = join(temp, "variables.json");
  writeFileSync(path, JSON.stringify({ USER_NAME: "Ada", USER_LEVEL: 3, ENABLED: true, IGNORED: null }));
  assert.deepEqual(loadProfile(path), { USER_NAME: "Ada", USER_LEVEL: "3", ENABLED: "true" });
  writeFileSync(path, JSON.stringify({ BAD: { nested: true } }));
  assert.throws(() => loadProfile(path), /must be a string/);
});

test("time variables are deterministic and injectable", () => {
  const values = timeVariables(new Date("2026-12-06T10:30:00Z"), "UTC");
  assert.equal(values.CURRENT_DATE, "2026-12-06");
  assert.equal(values.CURRENT_TIME, "10:30");
  assert.equal(values.CURRENT_WEEKDAY, "Sunday");
  assert.equal(values.CURRENT_TIMEZONE, "UTC");
});

test("extension mutates every prompt collection without forcing a replacement prompt", async () => {
  const path = join(temp, "active.json");
  writeFileSync(path, JSON.stringify({ USER_NAME: "Ada" }));
  process.env.PI_VARIABLES_FILE = path;
  delete process.env.PI_VARIABLES_TIME;
  const { default: extension } = await import("../index.ts");
  const handlers = {};
  const commands = {};
  extension({ on: (name, handler) => { handlers[name] = handler; }, registerCommand: (name, definition) => { commands[name] = definition; } });
  const event = {
    systemPromptOptions: {
      customPrompt: "Hello {{USER_NAME}}",
      appendSystemPrompt: "Unknown: {{UNKNOWN}}",
      sections: { later: "{{USER_NAME}}" },
      promptGuidelines: ["Serve {{USER_NAME}}"],
      toolGuidelines: { read: ["Read for {{USER_NAME}}"] },
    },
  };
  const returned = await handlers.before_agent_start(event, { hasUI: false });
  assert.equal(returned, undefined);
  assert.equal(event.systemPromptOptions.customPrompt, "Hello Ada");
  assert.equal(event.systemPromptOptions.appendSystemPrompt, "Unknown: {{UNKNOWN}}");
  assert.equal(event.systemPromptOptions.sections.later, "Ada");
  assert.deepEqual(event.systemPromptOptions.promptGuidelines, ["Serve Ada"]);
  assert.deepEqual(event.systemPromptOptions.toolGuidelines.read, ["Read for Ada"]);
  assert.ok(commands.variables);
});
