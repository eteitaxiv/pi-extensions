import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";

import { cronToOnCalendar } from "../index.ts";

const temp = mkdtempSync(join(tmpdir(), "pi-ete-scheduler-"));
test.after(() => rmSync(temp, { recursive: true, force: true }));

test("cron converts to timezone-qualified OnCalendar expressions", () => {
  assert.equal(cronToOnCalendar("0 11 * * 1", "Europe/Istanbul"), "Mon *-*-* 11:00:00 Europe/Istanbul");
  assert.equal(cronToOnCalendar("*/15 8 * * *", "UTC"), "*-*-* 08:0/15:00 UTC");
  assert.equal(cronToOnCalendar("* * * * *", "UTC"), "*-*-* *:*:00 UTC");
  assert.equal(cronToOnCalendar("5 4 3 * *", "UTC"), "*-*-3 04:05:00 UTC");
});

test("unsupported or ambiguous cron forms fail explicitly", () => {
  assert.throws(() => cronToOnCalendar("0 11 * 1 *", "UTC"), /month restrictions/);
  assert.throws(() => cronToOnCalendar("0 11 1 * 1", "UTC"), /OR semantics/);
  assert.throws(() => cronToOnCalendar("bad", "UTC"), /5 fields/);
});

test("packaged runner reads a schedule and invokes Pi without a shell or private defaults", () => {
  const store = join(temp, "store");
  const work = join(temp, "work");
  const fakeBin = join(temp, "bin");
  for (const directory of [store, work, fakeBin]) mkdirSync(directory, { recursive: true });
  const promptFile = join(store, "job.prompt.md");
  writeFileSync(promptFile, "Synthetic scheduled prompt");
  writeFileSync(join(store, "job.json"), JSON.stringify({ cwd: work, promptFile, name: "Synthetic", thinking: "low" }));
  const argsLog = join(temp, "pi-args.json");
  const fakePi = join(fakeBin, "pi");
  writeFileSync(fakePi, `#!/bin/sh\nprintf '%s' "$*" > ${JSON.stringify(argsLog)}\n`);
  chmodSync(fakePi, 0o755);
  const result = spawnSync(process.execPath, [join(process.cwd(), "resources", "pi-ete-sched-run.mjs"), "job"], {
    env: { ...process.env, PI_SCHEDULER_STORE: store, PI_SCHEDULER_PI: fakePi },
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr);
  const args = readFileSync(argsLog, "utf8");
  assert.match(args, /^-p -a --thinking low --name Synthetic -- \d{4}-\d{2}-\d{2} -- Synthetic scheduled prompt$/);
  assert.doesNotMatch(args, /gomodel|gerge/);
});
