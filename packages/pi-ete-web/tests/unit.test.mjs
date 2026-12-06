import test from "node:test";
import assert from "node:assert/strict";

delete process.env.DELPHI_ASK_URL;
const { default: extension } = await import("../index.ts");
const tools = new Map();
const handlers = new Map();
const commands = new Map();
extension({ on: (name, handler) => handlers.set(name, handler), registerTool: (tool) => tools.set(tool.name, tool), registerCommand: (name, command) => commands.set(name, command) });

test("registers browser, evaluation, research, and lifecycle surfaces", () => {
  assert.deepEqual([...tools.keys()], ["kitesurf_browse", "kitesurf_eval", "delphi_ask"]);
  assert.ok(handlers.has("before_agent_start"));
  assert.ok(handlers.has("session_shutdown"));
  assert.ok(commands.has("web"));
});

test("prompt doctrine is generic, honest, and explicit about missing Delphi", async () => {
  const event = { systemPromptOptions: { sections: {} } };
  await handlers.get("before_agent_start")(event, {});
  const section = event.systemPromptOptions.sections.web;
  assert.match(section, /Kitesurf\/0.0.1/);
  assert.match(section, /Never disguise/);
  assert.match(section, /NOT configured/);
});

test("Delphi fails closed with setup instructions when no endpoint is configured", async () => {
  const result = await tools.get("delphi_ask").execute("id", { question: "test" });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /DELPHI_ASK_URL/);
});

test("browser schemas constrain output and wait values", () => {
  const browse = tools.get("kitesurf_browse").parameters;
  assert.equal(browse.properties.maxChars.maximum, 20000);
  assert.equal(browse.properties.waitMs.maximum, 10000);
  assert.deepEqual(browse.required, ["url"]);
});
