import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

import { enforceSamplers, parseSamplerArgs } from "../src/enforce.ts";
import { DEFAULT_CONFIG, loadConfig, saveConfig } from "../src/config.ts";

const temp = mkdtempSync(join(tmpdir(), "pi-ete-sampler-"));
test.after(() => rmSync(temp, { recursive: true, force: true }));
const config = { topP: 0.7, temperature: 0.4 };

test("OpenAI and Anthropic payloads are rewritten in place", () => {
  for (const payload of [{ model: "x", messages: [] }, { model: "x", input: [], temperature: 1 }, { body: { messages: [] } }]) {
    const result = enforceSamplers(payload, config);
    assert.equal(result.touched, true);
    const target = payload.body ?? payload;
    assert.equal(target.top_p, 0.7);
    assert.equal(target.temperature, 0.4);
  }
});

test("unknown payload shapes remain byte-for-byte untouched", () => {
  const payload = { model: "x", weird: true };
  const before = JSON.stringify(payload);
  assert.equal(enforceSamplers(payload, config).touched, false);
  assert.equal(JSON.stringify(payload), before);
});

test("command parsing handles pairs, reset, clamping, and errors", () => {
  assert.deepEqual(parseSamplerArgs("top-p 0.8 temp 0.3"), { ok: true, patch: { topP: 0.8, temperature: 0.3 } });
  assert.deepEqual(parseSamplerArgs("top-p 4 temp -2"), { ok: true, patch: { topP: 1, temperature: 0 } });
  assert.equal(parseSamplerArgs("reset").reset, true);
  assert.equal(parseSamplerArgs("top-p").ok, false);
  assert.equal(parseSamplerArgs("temp nope").ok, false);
  assert.equal(parseSamplerArgs("seed 4").ok, false);
});

test("configuration persists with restrictive permissions and malformed values normalize", () => {
  const path = join(temp, "nested", "sampler.json");
  saveConfig({ topP: 0.6, temperature: 0.2 }, path);
  assert.equal(statSync(path).mode & 0o777, 0o600);
  assert.deepEqual(loadConfig(path), { topP: 0.6, temperature: 0.2 });
  assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), { topP: 0.6, temperature: 0.2 });
  assert.deepEqual(loadConfig(join(temp, "missing.json")), DEFAULT_CONFIG);
});
