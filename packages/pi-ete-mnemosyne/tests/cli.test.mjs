import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

import { formatRecallJson, prettyJson, recallArgs, runMnemosyne, storeArgs } from "../src/cli.ts";

const temp = mkdtempSync(join(tmpdir(), "pi-ete-mnemosyne-"));
const oldCli = process.env.MNEMOSYNE_CLI;
test.after(() => {
  if (oldCli === undefined) delete process.env.MNEMOSYNE_CLI;
  else process.env.MNEMOSYNE_CLI = oldCli;
  rmSync(temp, { recursive: true, force: true });
});

test("store always supplies an explicit source before optional importance", () => {
  assert.deepEqual(storeArgs("fact", "pi", 0.8), ["fact", "pi", "0.8"]);
  assert.deepEqual(storeArgs("fact"), ["fact", "pi"]);
});

test("recall always selects the full JSON path", () => {
  assert.deepEqual(recallArgs("query", 10), ["query", "10", "--json"]);
  assert.deepEqual(recallArgs("query", undefined, true), ["query", "--json", "--explain"]);
});

test("recall formatting preserves complete content and metadata", () => {
  const content = "x".repeat(1000);
  const formatted = formatRecallJson(JSON.stringify({ query: "test", results: [{ id: "abc", content, score: 0.75, source: "test" }] }));
  assert.ok(formatted.includes(content));
  assert.match(formatted, /Score: 0.750/);
  assert.match(formatted, /source: test/);
  assert.equal(formatRecallJson("not json"), "not json");
  assert.equal(prettyJson("not json"), "not json");
});

test("CLI execution uses the configured executable and captures stdout", async () => {
  const executable = join(temp, "fake-mnemosyne");
  const log = join(temp, "args");
  writeFileSync(executable, `#!/bin/sh\nprintf '%s' "$*" > ${JSON.stringify(log)}\nprintf 'synthetic output\\n'\n`);
  chmodSync(executable, 0o755);
  process.env.MNEMOSYNE_CLI = executable;
  assert.equal(await runMnemosyne("store", storeArgs("fact", "pi", 0.5)), "synthetic output");
  assert.equal(readFileSync(log, "utf8"), "store fact pi 0.5");
});
