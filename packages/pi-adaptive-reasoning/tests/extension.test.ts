import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

import {
  defaultConfig,
  getConfigPath,
  parseLevelList,
  readConfig,
  validateConfig,
  writeConfig,
} from "../src/config.ts";
import { decideReasoning, fetchWithBaseUrl, parseChatLevel } from "../src/decision.ts";
import adaptiveReasoningExtension, { bypassReason } from "../index.ts";

let tempDir: string;
let oldConfigPath: string | undefined;

before(() => {
  tempDir = mkdtempSync(join(tmpdir(), "pi-adaptive-reasoning-"));
  oldConfigPath = process.env.PI_ADAPTIVE_REASONING_CONFIG;
  process.env.PI_ADAPTIVE_REASONING_CONFIG = join(tempDir, "config.json");
});

after(() => {
  if (oldConfigPath === undefined) delete process.env.PI_ADAPTIVE_REASONING_CONFIG;
  else process.env.PI_ADAPTIVE_REASONING_CONFIG = oldConfigPath;
  rmSync(tempDir, { recursive: true, force: true });
});

function classifierModel() {
  return {
    type: "classifier",
    provider: "test-provider",
    id: "test-decision",
    name: "Test decision",
    api: "typesafe-system-one",
    baseUrl: "https://decision.example/v1",
    input: ["text"],
    cost: {},
    contextWindow: 100000,
  };
}

function chatModel(provider = "gomodel", id = "glm-latest") {
  return {
    provider,
    id,
    name: "Test chat",
    api: "openai-completions",
    baseUrl: "https://chat.example/v1",
    input: ["text"],
    cost: {},
    reasoning: true,
    contextWindow: 100000,
    maxTokens: 10000,
  };
}

function choiceResult(level = "low", probability = 0.9) {
  return {
    stopReason: "stop",
    answers: {
      reasoning: {
        type: "choice",
        choice: level,
        probabilities: { [level]: probability },
        confidence: probability,
      },
    },
  };
}

function decisionContext(overrides: Record<string, unknown> = {}) {
  const model = chatModel();
  const classifier = classifierModel();
  return {
    model,
    signal: undefined,
    sessionManager: { getBranch: () => [] },
    modelRegistry: {
      findOfType: () => classifier,
      find: () => model,
      classify: async () => choiceResult(),
      streamSimple: () => ({
        result: async () => ({ stopReason: "stop", content: [{ type: "text", text: "low" }] }),
      }),
    },
    ...overrides,
  } as any;
}

function classifierConfig(patch: Record<string, unknown> = {}) {
  return {
    ...defaultConfig(),
    enabled: true,
    source: { type: "classifier", provider: "test-provider", model: "test-decision" },
    ...patch,
  } as any;
}

test("code defaults are inert and do not hard-code Jev", () => {
  const config = defaultConfig();
  assert.equal(config.enabled, false);
  assert.equal(config.scope, "first");
  assert.deepEqual(config.targetLevels, ["low", "high"]);
  assert.deepEqual(config.protectedLevels, ["off", "xhigh", "max"]);
  assert.deepEqual(config.source, { type: "current" });
});

test("level parsing accepts none as off and rejects unknown levels", () => {
  assert.deepEqual(parseLevelList("low, high none"), ["low", "high", "off"]);
  assert.throws(() => parseLevelList("low,enormous"), /Unknown thinking level/);
});

test("configuration rejects empty targets and target/protected overlap", () => {
  assert.match(validateConfig(classifierConfig({ targetLevels: [] })).join(" "), /at least one target/);
  assert.match(validateConfig(classifierConfig({ targetLevels: ["low", "max"] })).join(" "), /overlap: max/);
});

test("configuration persists at the isolated path with source-specific API settings", () => {
  const source = {
    type: "classifier" as const,
    provider: "typesafe",
    model: "jev-latest",
    apiKey: "secret",
    baseUrl: "https://proxy.example/v1",
  };
  writeConfig({ enabled: true, source });
  assert.equal(getConfigPath(), join(tempDir, "config.json"));
  assert.deepEqual(readConfig().source, source);
  assert.equal(JSON.parse(readFileSync(getConfigPath(), "utf8")).source.apiKey, "secret");
});

test("classifier backend sends typed criteria, prompt metadata, auth and timeout options", async () => {
  let captured: any;
  const ctx = decisionContext({
    modelRegistry: {
      findOfType: (type: string, provider: string, id: string) => {
        assert.equal(type, "classifier");
        assert.equal(provider, "test-provider");
        assert.equal(id, "test-decision");
        return classifierModel();
      },
      classify: async (_model: unknown, context: unknown, options: unknown) => {
        captured = { context, options };
        return choiceResult("low", 0.93);
      },
    },
  });
  const config = classifierConfig({
    maxPromptChars: 1000,
    source: {
      type: "classifier",
      provider: "test-provider",
      model: "test-decision",
      apiKey: "override-key",
      baseUrl: "https://proxy.example/v1",
    },
  });
  const result = await decideReasoning(ctx, config, { prompt: "x".repeat(1200), imageCount: 2, hasPriorConversation: true });
  assert.deepEqual(result, { ok: true, level: "low", confidence: 0.93, source: "decision test-provider/test-decision" });
  const state = (captured.context as any).state;
  assert.equal(state.currentRequest.length, 1000);
  assert.equal(state.requestTruncated, true);
  assert.equal(state.imageCount, 2);
  assert.equal(state.hasPriorConversation, true);
  assert.deepEqual(Object.keys((captured.context as any).questions.reasoning.criteria), ["low", "high"]);
  assert.equal((captured.options as any).apiKey, "override-key");
  assert.equal((captured.options as any).maxRetries, 0);
  assert.equal(typeof (captured.options as any).fetch, "function");
});

test("classifier provider errors and malformed choices fail open", async () => {
  const providerError = decisionContext({
    modelRegistry: {
      findOfType: () => classifierModel(),
      classify: async () => ({ stopReason: "error", errorMessage: "HTTP 401", answers: {} }),
    },
  });
  assert.deepEqual(await decideReasoning(providerError, classifierConfig(), { prompt: "test", imageCount: 0, hasPriorConversation: false }), {
    ok: false,
    source: "decision test-provider/test-decision",
    error: "HTTP 401",
  });

  const malformed = decisionContext({
    modelRegistry: {
      findOfType: () => classifierModel(),
      classify: async () => choiceResult("max"),
    },
  });
  const result = await decideReasoning(malformed, classifierConfig(), { prompt: "test", imageCount: 0, hasPriorConversation: false });
  assert.equal(result.ok, false);
  assert.match((result as any).error, /no valid reasoning-level choice/);
});

test("decision deadline aborts a hung provider instead of blocking the prompt", async () => {
  const ctx = decisionContext({
    modelRegistry: {
      findOfType: () => classifierModel(),
      classify: async () => new Promise(() => {}),
    },
  });
  const result = await decideReasoning(ctx, classifierConfig({ timeoutMs: 10 }), {
    prompt: "test",
    imageCount: 0,
    hasPriorConversation: false,
  });
  assert.equal(result.ok, false);
  assert.match((result as any).error, /timed out after 10 ms/);
});

test("current chat backend follows the active model and constrains its decision call", async () => {
  let captured: any;
  const active = chatModel("current-provider", "current-model");
  const ctx = decisionContext({
    model: active,
    modelRegistry: {
      streamSimple: (model: unknown, context: unknown, options: unknown) => {
        captured = { model, context, options };
        return { result: async () => ({ stopReason: "stop", content: [{ type: "text", text: "HIGH." }] }) };
      },
    },
  });
  const config = { ...defaultConfig(), enabled: true, source: { type: "current" } } as any;
  const result = await decideReasoning(ctx, config, { prompt: "Solve this design", imageCount: 0, hasPriorConversation: false });
  assert.deepEqual(result, { ok: true, level: "high", source: "current pi chat model" });
  assert.equal(captured.model, active);
  assert.equal(captured.options.reasoning, "low");
  assert.equal(captured.options.maxTokens, 512);
  assert.equal(captured.options.disableContinuation, true);
  assert.match(captured.context.systemPrompt, /exactly one token from: low, high/);
});

test("fixed chat backend uses the configured model and rejects explanatory output", async () => {
  const fixed = chatModel("fixed-provider", "fixed-model");
  let text = "low";
  const ctx = decisionContext({
    modelRegistry: {
      find: (provider: string, id: string) => {
        assert.equal(provider, "fixed-provider");
        assert.equal(id, "fixed-model");
        return fixed;
      },
      streamSimple: () => ({ result: async () => ({ stopReason: "stop", content: [{ type: "text", text }] }) }),
    },
  });
  const config = { ...defaultConfig(), source: { type: "chat", provider: "fixed-provider", model: "fixed-model" } } as any;
  assert.equal((await decideReasoning(ctx, config, { prompt: "test", imageCount: 0, hasPriorConversation: false })).ok, true);
  text = "I would choose low because this is simple.";
  const invalid = await decideReasoning(ctx, config, { prompt: "test", imageCount: 0, hasPriorConversation: false });
  assert.equal(invalid.ok, false);
  assert.match((invalid as any).error, /invalid answer/);
});

test("chat answer parser accepts only exact configured levels", () => {
  assert.equal(parseChatLevel(" low. ", ["low", "high"]), "low");
  assert.equal(parseChatLevel("none", ["off", "high"]), "off");
  assert.equal(parseChatLevel("max", ["low", "high"]), undefined);
  assert.equal(parseChatLevel("low because it is easy", ["low", "high"]), undefined);
});

test("base URL fetch wrapper rewrites only the configured endpoint prefix", async () => {
  const originalFetch = globalThis.fetch;
  const urls: string[] = [];
  globalThis.fetch = (async (input: any) => {
    urls.push(input instanceof Request ? input.url : String(input));
    return new Response("{}");
  }) as typeof fetch;
  try {
    const wrapped = fetchWithBaseUrl("https://old.example/v1", "https://new.example/openai");
    await wrapped("https://old.example/v1/classify");
    await wrapped(new Request("https://old.example/v1/chat", { method: "POST", body: "{}" }));
    await wrapped("https://elsewhere.example/untouched");
    assert.deepEqual(urls, [
      "https://new.example/openai/classify",
      "https://new.example/openai/chat",
      "https://elsewhere.example/untouched",
    ]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("gate implements first/all scope and protected levels without API calls", () => {
  const config = classifierConfig();
  assert.equal(bypassReason(config, "high", 0), undefined);
  assert.equal(bypassReason(config, "high", 1), "not-first");
  assert.equal(bypassReason({ ...config, scope: "all" }, "high", 1), undefined);
  assert.equal(bypassReason(config, "max", 0), "protected");
  assert.equal(bypassReason(config, "off", 0), "protected");
  assert.equal(bypassReason({ ...config, enabled: false }, "high", 0), "disabled");
});

function extensionHarness(level = "high") {
  const handlers: Record<string, Function> = {};
  const changes: string[] = [];
  let currentLevel = level;
  const pi = {
    on: (name: string, handler: Function) => {
      handlers[name] = handler;
    },
    registerCommand: () => {},
    getThinkingLevel: () => currentLevel,
    setThinkingLevel: (next: string) => {
      currentLevel = next;
      changes.push(next);
    },
  };
  adaptiveReasoningExtension(pi as any);
  return {
    handlers,
    changes,
    getLevel: () => currentLevel,
    setLevel: (next: string) => {
      currentLevel = next;
    },
  };
}

function beforeEvent(prompt = "What is 2+2?") {
  // Deliberately omit images: real print/RPC runs can omit the declared array.
  return { messageType: "user", prompt } as any;
}

test("before_agent_start sets the classifier choice before the main run", async () => {
  writeConfig(classifierConfig());
  const harness = extensionHarness("high");
  let calls = 0;
  const ctx = decisionContext({
    modelRegistry: {
      findOfType: () => classifierModel(),
      classify: async () => {
        calls++;
        return choiceResult("low");
      },
    },
  });
  await harness.handlers.before_agent_start(beforeEvent(), ctx);
  assert.equal(calls, 1);
  assert.equal(harness.getLevel(), "low");
  assert.deepEqual(harness.changes, ["low"]);
});

test("protected level bypasses classification entirely", async () => {
  writeConfig(classifierConfig());
  const harness = extensionHarness("max");
  let calls = 0;
  const ctx = decisionContext({
    modelRegistry: {
      findOfType: () => classifierModel(),
      classify: async () => {
        calls++;
        return choiceResult("low");
      },
    },
  });
  await harness.handlers.before_agent_start(beforeEvent(), ctx);
  assert.equal(calls, 0);
  assert.equal(harness.getLevel(), "max");
  assert.deepEqual(harness.changes, []);
});

test("first-only mode recognizes prior user messages after resume", async () => {
  writeConfig(classifierConfig({ scope: "first" }));
  const harness = extensionHarness("high");
  let calls = 0;
  const ctx = decisionContext({
    sessionManager: { getBranch: () => [{ type: "message", message: { role: "user" } }] },
    modelRegistry: {
      findOfType: () => classifierModel(),
      classify: async () => {
        calls++;
        return choiceResult("low");
      },
    },
  });
  await harness.handlers.before_agent_start(beforeEvent(), ctx);
  assert.equal(calls, 0);
  assert.equal(harness.getLevel(), "high");
});

test("all-message mode classifies follow-ups", async () => {
  writeConfig(classifierConfig({ scope: "all" }));
  const harness = extensionHarness("high");
  let calls = 0;
  const ctx = decisionContext({
    sessionManager: { getBranch: () => [{ type: "message", message: { role: "user" } }] },
    modelRegistry: {
      findOfType: () => classifierModel(),
      classify: async () => {
        calls++;
        return choiceResult("low");
      },
    },
  });
  await harness.handlers.before_agent_start(beforeEvent(), ctx);
  assert.equal(calls, 1);
  assert.equal(harness.getLevel(), "low");
});

test("a manual protected change made during classification wins the race", async () => {
  writeConfig(classifierConfig());
  const harness = extensionHarness("high");
  const ctx = decisionContext({
    modelRegistry: {
      findOfType: () => classifierModel(),
      classify: async () => {
        harness.setLevel("max");
        return choiceResult("low");
      },
    },
  });
  await harness.handlers.before_agent_start(beforeEvent(), ctx);
  assert.equal(harness.getLevel(), "max");
  assert.deepEqual(harness.changes, []);
});

test("custom runs and provider failures leave reasoning untouched", async () => {
  writeConfig(classifierConfig());
  const harness = extensionHarness("high");
  let calls = 0;
  const ctx = decisionContext({
    modelRegistry: {
      findOfType: () => classifierModel(),
      classify: async () => {
        calls++;
        return { stopReason: "error", errorMessage: "offline", answers: {} };
      },
    },
  });
  await harness.handlers.before_agent_start({ messageType: "custom", message: {} } as any, ctx);
  assert.equal(calls, 0);
  await harness.handlers.before_agent_start(beforeEvent(), ctx);
  assert.equal(calls, 1);
  assert.equal(harness.getLevel(), "high");
  assert.deepEqual(harness.changes, []);
});
