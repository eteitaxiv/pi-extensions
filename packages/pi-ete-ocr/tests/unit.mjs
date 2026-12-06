import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, statSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

import { decideBackend, garbageRatio, looksMojibake } from "../src/route.ts";
import { isImage, mistralSupported, sniffMime } from "../src/mime.ts";

const temp = mkdtempSync(join(tmpdir(), "pi-ete-ocr-unit-"));
test.after(() => rmSync(temp, { recursive: true, force: true }));

test("routing keeps clean digital documents local", () => {
  const clean = "This is an ordinary digital document with enough readable words to remain local.".repeat(2);
  const result = decideBackend({ mime: "application/pdf", tikaText: clean, tikaMeta: { "pdf:chars-per-page": "120" }, tikaFailed: false });
  assert.equal(result.backend, "tika");
  assert.equal(decideBackend({ mime: "text/plain", tikaText: clean, tikaMeta: null, tikaFailed: false }).backend, "tika");
});

test("routing escalates images, scans, empty text, mojibake, and failed PDF extraction", () => {
  for (const args of [
    { mime: "image/png", tikaText: null, tikaMeta: null, tikaFailed: true },
    { mime: "application/pdf", tikaText: "OCR text", tikaMeta: { "pdf:chars-per-page": ["0", "0"] }, tikaFailed: false },
    { mime: "application/pdf", tikaText: "", tikaMeta: null, tikaFailed: false },
    { mime: "application/pdf", tikaText: `Damaged text �� ${"word ".repeat(60)}`, tikaMeta: null, tikaFailed: false },
    { mime: "application/pdf", tikaText: null, tikaMeta: null, tikaFailed: true },
  ]) assert.equal(decideBackend(args).backend, "mistral");
});

test("unsupported Mistral formats stay on Tika even when local extraction fails", () => {
  const result = decideBackend({ mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", tikaText: null, tikaMeta: null, tikaFailed: true });
  assert.equal(result.backend, "tika");
  assert.match(result.reason, /not supported/);
});

test("garbage and mojibake heuristics are conservative", () => {
  assert.equal(garbageRatio("too few words"), 0);
  assert.ok(garbageRatio("xzqwt ".repeat(30)) > 0.08);
  assert.ok(looksMojibake("replacement \uFFFD character"));
  assert.equal(looksMojibake("Normal Turkish: ğüşiöç ĞÜŞİÖÇ"), false);
});

test("MIME sniffing uses magic bytes and extension fallbacks", () => {
  const pdf = join(temp, "mislabeled.bin");
  const png = join(temp, "image.dat");
  const docx = join(temp, "document.docx");
  writeFileSync(pdf, "%PDF-1.4\n");
  writeFileSync(png, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]));
  writeFileSync(docx, Buffer.from([0x50, 0x4b, 3, 4]));
  assert.equal(sniffMime(pdf).mime, "application/pdf");
  assert.equal(sniffMime(png).mime, "image/png");
  assert.match(sniffMime(docx).mime, /wordprocessingml/);
  assert.equal(sniffMime(join(temp, "missing.txt")).mime, "text/plain");
  assert.ok(isImage("image/jpeg"));
  assert.ok(mistralSupported("application/pdf"));
  assert.equal(mistralSupported("text/plain"), false);
});

test("configuration is isolated, persistent, chmod 600, and environment keys take precedence", async () => {
  const path = join(temp, "nested", "ocr.json");
  process.env.PI_OCR_CONFIG = path;
  delete process.env.MISTRAL_API_KEY;
  const config = await import("../src/config.ts");
  assert.equal(config.configPath(), path);
  assert.equal(config.getConfig().tikaUrl, "http://127.0.0.1:9998");
  config.updateConfig({ mistralApiKey: "stored-test-key", maxOutputChars: 1234 });
  assert.equal(statSync(path).mode & 0o777, 0o600);
  assert.equal(JSON.parse(readFileSync(path, "utf8")).maxOutputChars, 1234);
  assert.equal(config.mistralApiKey(), "stored-test-key");
  process.env.MISTRAL_API_KEY = "environment-test-key";
  assert.equal(config.mistralApiKey(), "environment-test-key");
  delete process.env.MISTRAL_API_KEY;
});
