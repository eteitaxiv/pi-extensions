import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

import { normalizeLocation, readConfig, writeConfig } from "../src/config.ts";
import { runDate, runInxiWeather } from "../src/exec.ts";

const temp = mkdtempSync(join(tmpdir(), "pi-ete-time-weather-"));
const oldPath = process.env.PATH;
const oldConfig = process.env.PI_TIME_AND_WEATHER_CONFIG;
test.after(() => {
  process.env.PATH = oldPath;
  if (oldConfig === undefined) delete process.env.PI_TIME_AND_WEATHER_CONFIG;
  else process.env.PI_TIME_AND_WEATHER_CONFIG = oldConfig;
  rmSync(temp, { recursive: true, force: true });
});

test("location validation normalizes whitespace and country code", () => {
  assert.equal(normalizeLocation("  New   York , us "), "New York,US");
  assert.equal(normalizeLocation("İstanbul,tr"), "İstanbul,TR");
  for (const value of ["Berlin", "Berlin,Germany", "Berlin,DE;rm", ""]) assert.throws(() => normalizeLocation(value));
});

test("configuration is persistent and uses restrictive permissions", () => {
  const path = join(temp, "config", "weather.json");
  process.env.PI_TIME_AND_WEATHER_CONFIG = path;
  writeConfig({ defaultLocation: "Berlin,DE" });
  assert.deepEqual(readConfig(), { defaultLocation: "Berlin,DE" });
  assert.equal(statSync(path).mode & 0o777, 0o600);
  writeConfig({});
  assert.deepEqual(readConfig(), {});
});

test("date runs without a shell and weather invokes inxi with clean-color arguments", async () => {
  assert.ok((await runDate()).length > 5);
  const bin = join(temp, "bin");
  mkdirSync(bin, { recursive: true });
  const log = join(temp, "inxi-args.json");
  const script = join(bin, "inxi");
  writeFileSync(script, `#!/bin/sh\nprintf '%s' "$*" > ${JSON.stringify(log)}\nprintf 'Weather: clear, 20C\\n'\n`);
  chmodSync(script, 0o755);
  process.env.PATH = `${bin}:${oldPath}`;
  assert.equal(await runInxiWeather("Berlin,DE"), "Weather: clear, 20C");
  assert.equal(readFileSync(log, "utf8"), "-xxxw Berlin,DE -c 0");
});
