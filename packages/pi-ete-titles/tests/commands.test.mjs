import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

import titlesExtension from "../index.ts";
import { runTitleCommand, runTitleSettingsCommand } from "../src/command.ts";

const temp = mkdtempSync(join(tmpdir(), "pi-ete-titles-cmd-"));
test.after(() => rmSync(temp, { recursive: true, force: true }));

// A minimal fake host: captures commands/events, records session state.
function makeHost(config = {}) {
  const configFile = join(temp, `config-${Math.random().toString(36).slice(2)}.json`);
  if (Object.keys(config).length) writeFileSync(configFile, JSON.stringify(config));
  // The extension resolves its config through this env var.
  process.env.PI_TITLES_CONFIG = configFile;

  const host = {
    configFile,
    name: undefined,
    entries: [{ id: "e0", parentId: null, type: "user" }],
    usages: [],
    commands: new Map(),
    handlers: new Map(),
    registerCommand(command, options) {
      this.commands.set(command, options);
    },
    on(event, handler) {
      this.handlers.set(event, handler);
    },
    getSessionName() {
      return this.name;
    },
    setSessionName(value) {
      this.name = value;
    },
    appendEntry(customType, data) {
      this.entries.push({
        id: `e${this.entries.length}`,
        parentId: `e${this.entries.length - 1}`,
        type: "custom",
        customType,
        data,
      });
    },
    appendUsage(record) {
      this.usages.push(record);
    },
  };
  return host;
}

const fakeModel = {
  provider: "gomodel",
  id: "deepseek-flash-latest",
  name: "DeepSeek Flash (GoModel)",
  api: "openai-completions",
  reasoning: false,
  input: ["text"],
  contextWindow: 131072,
  maxTokens: 8192,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
};

function makeContext(host, { reply = '"A Good Title"', fail = false } = {}) {
  const notes = [];
  return {
    notes,
    mode: "rpc",
    hasUI: true,
    ui: {
      notify: (message, type) => notes.push({ message, type }),
      setStatus: () => {},
      select: async (title, options) => options[0],
      input: async () => undefined,
    },
    sessionManager: {
      getEntries: () => host.entries,
      getLeafId: () => (host.entries.length ? `e${host.entries.length - 1}` : null),
      buildSessionProjection: () => ({
        messages: [
          { role: "user", content: "Please fix the login bug", timestamp: 0 },
          { role: "assistant", content: [{ type: "text", text: "Fixed it." }], timestamp: 0 },
        ],
      }),
    },
    modelRegistry: {
      find: (provider, id) =>
        provider === fakeModel.provider && id === fakeModel.id ? fakeModel : undefined,
      getAvailableOfType: async () => [fakeModel],
      streamSimple: () => ({
        result: async () => ({
          role: "assistant",
          content: [{ type: "text", text: reply }],
          stopReason: fail ? "error" : "stop",
          errorMessage: fail ? "boom" : undefined,
          usage: { input: 100, output: 7, cacheRead: 0, cacheWrite: 0 },
        }),
      }),
    },
    model: fakeModel,
  };
}

function runCommand(host, command, args, contextOptions) {
  const ctx = makeContext(host, contextOptions);
  return host.commands.get(command).handler(args, ctx);
}

// ------------------------------------------------------------------ /title

test("/title with text sets a manual title without a model call", async () => {
  const host = makeHost();
  titlesExtension(host);
  await runCommand(host, "title", "My own name");
  assert.equal(host.name, "My own name");
  assert.equal(host.usages.length, 0);
});

test("/title generates, records usage, and notifies", async () => {
  const host = makeHost();
  titlesExtension(host);
  await runCommand(host, "title", "");
  assert.equal(host.name, "A Good Title");
  assert.equal(host.usages.length, 1);
  const record = host.usages[0];
  assert.equal(record.kind, "pi-ete-titles");
  assert.equal(record.provider, "gomodel");
  assert.equal(record.model, "deepseek-flash-latest");
  assert.equal(record.note, "session title");
  assert.equal(record.usage.input, 100);
  assert.equal(record.usage.output, 7);
  assert.equal(record.usage.totalTokens, 107);
  assert.equal(record.usage.cost.total, 0);
  assert.ok(host.commands.get("title").description.length > 0);
});

test("/title surfaces generation errors and clears status", async () => {
  const host = makeHost();
  titlesExtension(host);
  await runCommand(host, "title", "", { fail: true });
  assert.equal(host.name, undefined);
});

test("/title without transcript warns", async () => {
  const host = makeHost();
  titlesExtension(host);
  const ctx = makeContext(host);
  ctx.sessionManager.buildSessionProjection = () => ({ messages: [] });
  await host.commands.get("title").handler("", ctx);
  assert.equal(host.name, undefined);
  assert.match(ctx.notes.at(-1).message, /no text to name/);
});

// ---------------------------------------------------------- /title-settings

test("/title-settings argument forms update the config file", async () => {
  const host = makeHost();
  titlesExtension(host);

  await runCommand(host, "title-settings", "auto off");
  await runCommand(host, "title-settings", "model gomodel/deepseek-flash-latest");
  await runCommand(host, "title-settings", "model clear");
  await runCommand(host, "title-settings", "auto on");

  assert.deepEqual(JSON.parse(readFileSync(host.configFile, "utf8")), { auto: true, model: null });

  await runCommand(host, "title-settings", "model gomodel/deepseek-flash-latest");
  assert.equal(JSON.parse(readFileSync(host.configFile, "utf8")).model, "gomodel/deepseek-flash-latest");

  await runCommand(host, "title-settings", "model not-a-ref");
});

test("/title-settings rejects malformed model refs", async () => {
  const host = makeHost();
  titlesExtension(host);
  const ctx = makeContext(host);
  await host.commands.get("title-settings").handler("model not-a-ref", ctx);
  assert.match(ctx.notes.at(-1).message, /must look like/);
});

test("/title-settings chat override appends a session entry", async () => {
  const host = makeHost();
  titlesExtension(host);
  await runCommand(host, "title-settings", "chat off");
  assert.deepEqual(host.entries.at(-1), {
    id: "e1",
    parentId: "e0",
    type: "custom",
    customType: "pi-ete-titles",
    data: { auto: false },
  });
  await runCommand(host, "title-settings", "chat inherit");
  assert.deepEqual(host.entries.at(-1).data, {});
  const ctx = makeContext(host);
  await host.commands.get("title-settings").handler("chat nonsense", ctx);
  assert.match(ctx.notes.at(-1).message, /chat <on\|off\|inherit>/);
});

test("/title-settings headless prints a summary", async () => {
  const host = makeHost();
  titlesExtension(host);
  const ctx = makeContext(host);
  ctx.hasUI = false;
  const printed = [];
  const original = process.stdout.write.bind(process.stdout);
  process.stdout.write = (chunk) => {
    printed.push(String(chunk));
    return true;
  };
  try {
    await host.commands.get("title-settings").handler("", ctx);
  } finally {
    process.stdout.write = original;
  }
  const text = printed.join("");
  assert.match(text, /Auto-title \(default for new chats\): on/);
  assert.match(text, /Title model: session model/);
});

// ------------------------------------------------------------- auto-titling

const settle = () => new Promise((resolve) => setTimeout(resolve, 80));

test("turn_end auto-titles an unnamed session once", async () => {
  const host = makeHost();
  titlesExtension(host);
  const ctx = makeContext(host);
  host.handlers.get("turn_end")({ message: { stopReason: "stop" } }, ctx);
  await settle();
  assert.equal(host.name, "A Good Title");
  assert.equal(host.usages.length, 1);
});

test("turn_end skips named sessions, failed turns, and disabled overrides", async () => {
  const host = makeHost();
  titlesExtension(host);
  const ctx = makeContext(host);

  host.handlers.get("turn_end")({ message: { stopReason: "error" } }, ctx);
  await settle();
  assert.equal(host.name, undefined, "failed turns are not titled");

  host.name = "Already named";
  host.handlers.get("turn_end")({ message: { stopReason: "stop" } }, ctx);
  await settle();
  assert.equal(host.name, "Already named", "named sessions are not renamed");

  host.name = undefined;
  host.appendEntry("pi-ete-titles", { auto: false });
  host.handlers.get("turn_end")({ message: { stopReason: "stop" } }, ctx);
  await settle();
  assert.equal(host.name, undefined, "per-session off is honoured");
});

test("turn_end honours the global auto off setting", async () => {
  const host = makeHost({ auto: false });
  titlesExtension(host);
  const ctx = makeContext(host);
  host.handlers.get("turn_end")({ message: { stopReason: "stop" } }, ctx);
  await settle();
  assert.equal(host.name, undefined);
});

test("turn_end never auto-titles headless (print/json) runs", async () => {
  const host = makeHost();
  titlesExtension(host);
  for (const mode of ["print", "json"]) {
    const ctx = makeContext(host);
    ctx.mode = mode;
    host.handlers.get("turn_end")({ message: { stopReason: "stop" } }, ctx);
    await settle();
    assert.equal(host.name, undefined, `${mode} runs must not auto-title`);
  }
});

test("configured model missing falls back to the session model with a warning", async () => {
  const host = makeHost({ model: "nothing/nowhere" });
  titlesExtension(host);
  const ctx = makeContext(host);
  await host.commands.get("title").handler("", ctx);
  assert.equal(host.name, "A Good Title");
  assert.ok(ctx.notes.some((note) => /was not found/.test(note.message)));
});
