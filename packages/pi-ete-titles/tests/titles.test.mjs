import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

import {
  DEFAULT_CONFIG,
  effectiveAuto,
  readConfig,
  readSessionOverride,
  validateModelRef,
  writeConfig,
} from "../src/settings.ts";
import { buildTitleTranscript } from "../src/transcript.ts";
import { parseGeneratedTitle, MAX_TITLE_LENGTH } from "../src/title.ts";

const temp = mkdtempSync(join(tmpdir(), "pi-ete-titles-"));
test.after(() => rmSync(temp, { recursive: true, force: true }));

// ---------------------------------------------------------------- settings

test("config defaults when the file is missing or malformed", () => {
  assert.deepEqual(readConfig(join(temp, "missing.json")), DEFAULT_CONFIG);
  writeFileSync(join(temp, "bad.json"), "{not json");
  assert.deepEqual(readConfig(join(temp, "bad.json")), DEFAULT_CONFIG);
  writeFileSync(join(temp, "partial.json"), JSON.stringify({ auto: false, model: 7 }));
  assert.deepEqual(readConfig(join(temp, "partial.json")), { auto: false, model: null });
});

test("config round-trips and rejects malformed model refs", () => {
  const file = join(temp, "round.json");
  writeConfig({ auto: false, model: "gomodel/deepseek-flash-latest" }, file);
  assert.deepEqual(readConfig(file), { auto: false, model: "gomodel/deepseek-flash-latest" });
  writeConfig({ auto: true, model: "no-slashes" }, file);
  assert.equal(readConfig(file).model, null, "invalid model refs are dropped on read");
});

test("model refs must be provider/model-id", () => {
  assert.equal(validateModelRef("gomodel/deepseek-flash-latest"), undefined);
  assert.ok(validateModelRef("justamodel"));
  assert.ok(validateModelRef("a/b/c"));
  assert.ok(validateModelRef("/"));
});

test("session override follows the active branch", () => {
  const entries = [
    { id: "a", parentId: null, type: "user", customType: undefined },
    { id: "b", parentId: "a", type: "custom", customType: "pi-ete-titles", data: { auto: false } },
    { id: "c", parentId: "a", type: "custom", customType: "other-extension", data: { auto: true } },
    { id: "d", parentId: "c", type: "custom", customType: "pi-ete-titles", data: {} },
  ];
  assert.deepEqual(readSessionOverride(entries, "b"), { auto: false });
  assert.deepEqual(readSessionOverride(entries, "d"), {}, "empty data means inherit");
  assert.equal(readSessionOverride(entries, "a"), undefined);
  assert.equal(readSessionOverride([], "x"), undefined);
  // Unknown leaf falls back to the last entry.
  assert.deepEqual(readSessionOverride(entries), {});
});

test("effective auto prefers the session override", () => {
  assert.equal(effectiveAuto({ auto: true, model: null }, undefined), true);
  assert.equal(effectiveAuto({ auto: true, model: null }, { auto: false }), false);
  assert.equal(effectiveAuto({ auto: false, model: null }, { auto: true }), true);
  assert.equal(effectiveAuto({ auto: false, model: null }, {}), false);
});

// -------------------------------------------------------------- transcript

const msg = (role, content) => ({ role, content, timestamp: 0 });

test("transcript keeps user turns, drops tool results, marks images", () => {
  const transcript = buildTitleTranscript([
    msg("user", "Fix the login bug"),
    msg("assistant", [{ type: "text", text: "I will look into it." }]),
    { role: "toolResult", results: [], timestamp: 0 },
    msg("user", [{ type: "text", text: "Here:" }, { type: "image" }]),
  ]);
  assert.match(transcript, /^User: Fix the login bug/);
  assert.match(transcript, /User: Here:\n\[image\]$/m);
  assert.ok(!transcript.includes("toolResult"));
  assert.match(transcript, /Assistant: I will look into it\./);
});

test("transcript bounds long sessions to head and tail with an elision", () => {
  const messages = [
    msg("user", "0".repeat(700)),
    ...Array.from({ length: 30 }, (_, i) => msg("assistant", `reply-${i} ${"x".repeat(400)}`)),
    msg("user", "final question that must survive"),
  ];
  const transcript = buildTitleTranscript(messages);
  assert.ok(transcript.length < 7000, `transcript should be bounded, got ${transcript.length}`);
  assert.match(transcript, /^User: 0+/);
  assert.match(transcript, /User: final question that must survive$/);
  assert.ok(transcript.includes("[…]"));
});

test("compaction summaries are included, capped", () => {
  const transcript = buildTitleTranscript([
    { role: "compactionSummary", summary: "s".repeat(1000), tokensBefore: 1, timestamp: 0 },
    msg("user", "continue"),
  ]);
  assert.match(transcript, /^\[Earlier summary\] s{600}…/);
  assert.match(transcript, /User: continue/);
});

// ------------------------------------------------------------------- title

test("title parsing handles plain, quoted, fenced, labelled, and JSON replies", () => {
  assert.equal(parseGeneratedTitle("Fixing the login bug"), "Fixing the login bug");
  assert.equal(parseGeneratedTitle('"Quoted title"'), "Quoted title");
  assert.equal(parseGeneratedTitle("```markdown\nFenced title\n```"), "Fenced title");
  assert.equal(parseGeneratedTitle("Title: Labelled title"), "Labelled title");
  assert.equal(parseGeneratedTitle("Session title: Another one"), "Another one");
  assert.equal(parseGeneratedTitle("başlık: Türkçe başlık"), "Türkçe başlık");
  assert.equal(parseGeneratedTitle('{"title": "JSON title"}'), "JSON title");
  assert.equal(parseGeneratedTitle("Trailing period."), "Trailing period");
  assert.equal(parseGeneratedTitle("first line\nsecond line"), "first line");
});

test("title parsing rejects garbage and clips overlong titles", () => {
  assert.throws(() => parseGeneratedTitle("```"), Error);
  assert.throws(() => parseGeneratedTitle("!!! ..."), Error);
  const long = parseGeneratedTitle("w".repeat(200));
  assert.equal(Array.from(long).length, MAX_TITLE_LENGTH);
});

test("title parsing collapses whitespace", () => {
  assert.equal(parseGeneratedTitle("  a   b  "), "a b");
});
