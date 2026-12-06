#!/usr/bin/env node
/**
 * Standalone test harness for pi-imagerouter (Node >= 22.6 with native TS stripping).
 *
 *   node tests/e2e.mjs            unit tests + a live read of the public catalog (no key needed)
 *   IMAGEROUTER_TEST_KEY=... node tests/e2e.mjs --live
 *                                 additionally runs generate + edit through the extension's
 *                                 execute() against the free, unlimited "test/test" model.
 *
 * HOME is redirected to a temp dir so the real ~/.pi/imagerouter-config.json is never touched.
 */

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";

const live = process.argv.includes("--live");
const home = mkdtempSync(join(tmpdir(), "pi-imagerouter-test-"));
process.env.HOME = home;
process.chdir(home);

const here = fileURLToPath(new URL(".", import.meta.url));
const ext = await import(join(here, "..", "index.ts"));
const config = await import(join(here, "..", "src", "config.ts"));
const abilities = await import(join(here, "..", "src", "abilities.ts"));
const files = await import(join(here, "..", "src", "files.ts"));
const api = await import(join(here, "..", "src", "api.ts"));

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failed++;
    console.log(`  ✗ ${name}\n      ${err?.stack ?? err}`);
  }
}
const section = (title) => console.log(`\n${title}`);

// --- tiny fixtures -----------------------------------------------------------
// 1x1 GIF, 1x1 lossless-ish WebP (VP8L), 1x1 JPEG — all public-domain byte literals.
const GIF_1x1 = Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64");
const WEBP_1x1 = Buffer.from("UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==", "base64"); // VP8L 1x1
const JPEG_1x1 = Buffer.from(
  "/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAAAP/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AN//Z",
  "base64"
);
/** Minimal PNG encoder (RGB, 8-bit) so dimensions are exact without a fixture file. */
function png(width, height, rgb = [255, 0, 0]) {
  const row = Buffer.alloc(1 + width * 3);
  for (let x = 0; x < width; x++) row.set(rgb, 1 + x * 3);
  const raw = Buffer.concat(Array.from({ length: height }, () => row));
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (b) => {
    let c = 0xffffffff;
    for (const x of b) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc(body));
    return Buffer.concat([len, body, sum]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

// --- fake pi + ctx -------------------------------------------------------------
const tools = new Map();
const commands = new Map();
const handlers = {};
const notifications = [];
const pi = {
  registerTool(t) { tools.set(t.name, t); },
  registerCommand(n, o) { commands.set(n, o); },
  on(ev, h) { handlers[ev] = h; },
};
ext.default(pi);

const tool = (name) => {
  const t = tools.get(name);
  assert.ok(t, `tool ${name} registered`);
  return t;
};
const cmd = () => {
  const c = commands.get("imagerouter");
  assert.ok(c, "command /imagerouter registered");
  return c;
};
/** ctx with scripted dialog answers, consumed in order; an answer may be a (title, options) => string function. */
function scriptedUi(script) {
  const log = [];
  const take = (kind, title, options) => {
    const entry = script.find((s) => s.kind === kind && !s.used);
    let answer;
    if (entry) {
      entry.used = true;
      answer = typeof entry.answer === "function" ? entry.answer(title, options) : entry.answer;
    }
    log.push(`${kind}(${title ?? ""}) -> ${JSON.stringify(answer)}`);
    return Promise.resolve(answer);
  };
  return {
    log,
    notifications,
    mode: "tui",
    hasUI: true,
    cwd: home,
    signal: undefined,
    ui: {
      input: (title, placeholder) => take("input", title, [placeholder]),
      select: (title, options) => take("select", title, options),
      confirm: (title, message) => take("confirm", title, [message]),
      notify: (message, kind) => notifications.push({ message, kind }),
    },
  };
}

section("registration");
await test("exactly three tools + one command + before_agent_start", () => {
  assert.deepEqual([...tools.keys()], ["imagerouter_abilities", "imagerouter_generate", "imagerouter_edit"]);
  assert.deepEqual([...commands.keys()], ["imagerouter"]);
  assert.equal(typeof handlers.before_agent_start, "function");
});
await test("generate/edit schemas are lean and image arrays are bounded 1..16", () => {
  const g = tool("imagerouter_generate").parameters;
  assert.deepEqual(Object.keys(g.properties), ["prompt", "size", "quality"]);
  assert.deepEqual(g.required, ["prompt"]);
  const e = tool("imagerouter_edit").parameters;
  assert.deepEqual(Object.keys(e.properties), ["images", "prompt", "mask", "size", "quality"]);
  assert.equal(e.properties.images.minItems, 1);
  assert.equal(e.properties.images.maxItems, 16);
  assert.deepEqual(e.required, ["images"]);
});

section("system prompt section");
await test("unconfigured → NOT configured line; configured → enabled model line; handler returns nothing", async () => {
  const ev = { systemPromptOptions: { sections: {} } };
  const ret = await handlers.before_agent_start(ev, {});
  assert.equal(ret, undefined, "must not return { systemPrompt } (that would drop other sections)");
  assert.match(ev.systemPromptOptions.sections.imagerouter, /NOT configured/);
  assert.match(ev.systemPromptOptions.sections.imagerouter, /exactly ONE image/);
  config.writeConfig({ apiKey: "a".repeat(64), model: "test/test" });
  const ev2 = { systemPromptOptions: { sections: {} } };
  await handlers.before_agent_start(ev2, {});
  assert.match(ev2.systemPromptOptions.sections.imagerouter, /Enabled model: test\/test/);
  assert.doesNotMatch(ev2.systemPromptOptions.sections.imagerouter, /NOT configured/);
});

section("config");
await test("config file lives under the redirected HOME, is chmod 600, masks the key", () => {
  assert.ok(config.CONFIG_PATH.startsWith(home), config.CONFIG_PATH);
  assert.equal(statSync(config.CONFIG_PATH).mode & 0o777, 0o600);
  assert.equal(config.maskKey("synthetic-test-key"), "synt…-key");
  assert.equal(config.maskKey(undefined), "not set");
  assert.match(config.statusText(), /model: test\/test/);
});
await test("requireConfig explains what is missing", () => {
  config.writeConfig({ model: "" });
  assert.throws(() => config.requireConfig(), /model missing.*\/imagerouter/);
  config.writeConfig({ model: "test/test" });
});

section("abilities formatting");
await test("pricing: free, fixed, range, multi-provider", () => {
  const price = (providers) => abilities.formatPricing(providers);
  assert.equal(price([{ id: "runware", model_name: "x", pricing: { type: "fixed", value: 0 } }]), "free");
  assert.equal(price([{ id: "a", model_name: "x", pricing: { type: "fixed", value: 2 } }]), "$2 per image");
  assert.equal(
    price([{ id: "runware", model_name: "x", pricing: { type: "post_generation", range: { min: 0.0482, average: 0.0482, max: 0.0963 } } }]),
    "~$0.0482 per image ($0.0482–$0.0963)"
  );
  assert.equal(price([{ id: "a", model_name: "x", pricing: { type: "post_generation", value: 0.04 } }]), "$0.04 per image");
  assert.match(price([{ id: "a", model_name: "x", pricing: { type: "fixed", value: 0 } }, { id: "replicate", model_name: "y", pricing: { type: "calculated", range: { min: 0.001, average: 0.001, max: 0.009 } } }]), /^a: free \| replicate: ~\$0\.001 per image/);
});
await test("describeAbilities renders the live test/test shape and flags :free", () => {
  const a = abilities.abilitiesOf("test/test", { providers: [{ id: "test", model_name: "test/test", pricing: { type: "fixed", value: 0 } }], release_date: "2025-05-04", output: ["image"], supported_params: { text: true, mask: true, quality: true, edit: true } });
  const text = abilities.describeAbilities(a);
  assert.match(text, /Model: test\/test/);
  assert.match(text, /text prompt ✓ · image edit ✓ · mask ✓ · quality ✓/);
  assert.match(text, /Sizes: none listed — use auto/);
  assert.match(text, /Pricing: free · via test · released 2025-05-04/);
  const free = abilities.describeAbilities({ ...a, id: "x/y:free", mask: false, sizes: ["1024x1024"], customSize: true });
  assert.match(free, /Do not pass a mask/);
  assert.match(free, /3\/day observed/);
  assert.match(free, /Sizes: 1024x1024, custom \(any WxH\)/);
  const many = abilities.describeAbilities({ ...a, sizes: Array.from({ length: 45 }, (_, i) => `${i + 1}x${i + 1}`) });
  assert.match(many, /… \+5 more/);
});
await test("preflight drops soft mismatches and refuses hard ones", () => {
  const base = { id: "v/m", text: true, edit: true, mask: false, quality: false, sizes: ["1024x1024", "2048x2048"], customSize: false };
  let plan = abilities.preflight(base, { mode: "generate", prompt: "cat", size: "1024 x 1024", quality: "high" });
  assert.equal(plan.size, "1024x1024");
  assert.equal(plan.quality, undefined);
  assert.match(plan.notes.join(), /quality dropped/);
  assert.throws(() => abilities.preflight(base, { mode: "generate", prompt: "cat", size: "1536x1024" }), /does not support 1536x1024.*Valid sizes: 1024x1024, 2048x2048/);
  assert.throws(() => abilities.preflight(base, { mode: "generate", prompt: "cat", size: "big" }), /WIDTHxHEIGHT/);
  assert.throws(() => abilities.preflight(base, { mode: "edit", prompt: "cat", mask: true }), /does not support masks/);
  assert.throws(() => abilities.preflight({ ...base, edit: false }, { mode: "edit", prompt: "cat" }), /cannot edit images/);
  plan = abilities.preflight({ ...base, customSize: true }, { mode: "generate", prompt: "cat", size: "1536x1024" });
  assert.equal(plan.size, "1536x1024");
  assert.match(plan.notes.join(), /accepts custom sizes/);
  plan = abilities.preflight({ ...base, text: false }, { mode: "edit", prompt: "cat" });
  assert.equal(plan.prompt, undefined);
  assert.match(plan.notes.join(), /prompt dropped/);
  plan = abilities.preflight(base, { mode: "edit" });
  assert.equal(plan.prompt, undefined, "edit may be prompt-less");
  assert.throws(() => abilities.preflight(base, { mode: "generate", prompt: "" }), /needs a text prompt/);
});
await test("findModel: exact, case-insensitive, basename", () => {
  const catalog = { "black-forest-labs/FLUX-2-klein-4b": {}, "black-forest-labs/FLUX-2-klein-4b:free": {}, "bytedance/seedream-5.0-pro": {} };
  assert.deepEqual(abilities.findModel(catalog, "black-forest-labs/flux-2-klein-4b"), { exact: "black-forest-labs/FLUX-2-klein-4b", matches: ["black-forest-labs/FLUX-2-klein-4b"] });
  const r = abilities.findModel(catalog, "klein");
  assert.deepEqual(r.matches, ["black-forest-labs/FLUX-2-klein-4b", "black-forest-labs/FLUX-2-klein-4b:free"]);
  assert.deepEqual(abilities.findModel(catalog, "flux-2-klein-4b:free").matches, ["black-forest-labs/FLUX-2-klein-4b:free"]);
});

section("files");
await test("slugify + modelTag", () => {
  assert.equal(files.slugify("A serene mountain landscape at sunset, oil painting!"), "a-serene-mountain-landscape-at-sunset-oil");
  assert.equal(files.slugify("A serene mountain landscape at sunset, oil painting!").length <= 48, true);
  assert.equal(files.slugify("a-very-long-single-word-that-keeps-going-and-going-and-going-without-any-dashes-at-all"), "a-very-long-single-word-that-keeps-going-and");
  assert.equal(files.slugify("İstanbul'da bir gün — Çamlıca"), "istanbul-da-bir-gun-camlica");
  assert.equal(files.slugify("!!!"), "image");
  assert.ok(files.slugify("x".repeat(200)).length <= 48);
  assert.equal(files.modelTag("black-forest-labs/FLUX-2-klein-4b:free"), "flux-2-klein-4b-free");
});
await test("detectImage + imageDimensions (PNG, JPEG, WebP, GIF)", () => {
  assert.deepEqual(files.detectImage(png(7, 5)), { mime: "image/png", ext: "png" });
  assert.deepEqual(files.imageDimensions(png(7, 5)), { width: 7, height: 5 });
  assert.deepEqual(files.imageDimensions(png(3000, 1500)), { width: 3000, height: 1500 });
  assert.equal(files.detectImage(Buffer.from("not an image")), undefined);
  assert.equal(files.detectImage(JPEG_1x1)?.mime, "image/jpeg");
  assert.deepEqual(files.imageDimensions(JPEG_1x1), { width: 1, height: 1 });
  assert.equal(files.detectImage(GIF_1x1)?.mime, "image/gif");
  assert.deepEqual(files.imageDimensions(GIF_1x1), { width: 1, height: 1 });
  assert.equal(files.detectImage(WEBP_1x1)?.mime, "image/webp");
  assert.deepEqual(files.imageDimensions(WEBP_1x1), { width: 1, height: 1 });
});
await test("saveImage names <stamp>_<model>_<slug>.<ext> and never overwrites", async () => {
  const dir = join(home, "out");
  const p1 = await files.saveImage(png(2, 2), dir, "v/M:free", "red-square", "png");
  const p2 = await files.saveImage(png(2, 2), dir, "v/M:free", "red-square", "png");
  assert.match(p1, /\/out\/\d{8}-\d{6}_m-free_red-square\.png$/);
  assert.notEqual(p1, p2);
  assert.equal(readdirSync(dir).length, 2);
  writeFileSync(join(home, "fake.txt"), "hello");
  assert.throws(() => files.readInputImage(join(home, "missing.png")), /not found/);
  assert.throws(() => files.readInputImage(join(home, "fake.txt")), /not a PNG\/JPEG\/WebP\/GIF/);
  writeFileSync(join(home, "sq.png"), png(3, 4));
  assert.equal(files.readInputImage(join(home, "sq.png")).mime, "image/png");
});

section("tools: unconfigured / catalog (live, public)");
config.writeConfig({ apiKey: "", model: "" });
await test("all three tools refuse with the /imagerouter hint when unconfigured", async () => {
  for (const name of ["imagerouter_abilities", "imagerouter_generate", "imagerouter_edit"]) {
    await assert.rejects(
      () => tool(name).execute("id", name === "imagerouter_generate" ? { prompt: "x" } : name === "imagerouter_edit" ? { images: ["/x.png"] } : {}, undefined, undefined, scriptedUi([])),
      /not configured.*\/imagerouter/
    );
  }
});
config.writeConfig({ apiKey: "a".repeat(64), model: "no/such-model" });
await test("abilities: unknown model → error with closest matches", async () => {
  await assert.rejects(() => tool("imagerouter_abilities").execute("id", {}, undefined, undefined, scriptedUi([])), (err) => {
    assert.match(err.message, /not in ImageRouter's image catalog/);
    assert.match(err.message, /Closest|Run \/imagerouter/);
    return true;
  });
});
config.writeConfig({ apiKey: "a".repeat(64), model: "test/test" });
await test("abilities: live catalog entry for test/test", async () => {
  const res = await tool("imagerouter_abilities").execute("id", {}, undefined, undefined, scriptedUi([]));
  assert.equal(res.content[0].type, "text");
  assert.match(res.content[0].text, /Model: test\/test[\s\S]*mask ✓[\s\S]*Pricing: free/);
  assert.deepEqual(res.details, { model: "test/test" });
});
await test("generate: a malformed size is refused before any request", async () => {
  await assert.rejects(() => tool("imagerouter_generate").execute("id", { prompt: "cat", size: "huge" }, undefined, undefined, scriptedUi([])), /WIDTHxHEIGHT/);
});
await test("generate: an unlisted size on a fixed-size model is refused (nano-banana-2.1 has no custom)", async () => {
  config.writeConfig({ model: "google/nano-banana-2.1" });
  await assert.rejects(() => tool("imagerouter_generate").execute("id", { prompt: "cat", size: "123x456" }, undefined, undefined, scriptedUi([])), /does not support 123x456/);
  config.writeConfig({ model: "test/test" });
});
await test("edit: preflight refuses a mask-less model and a non-edit model", async () => {
  config.writeConfig({ model: "black-forest-labs/FLUX-2-klein-4b:free" }); // mask ✗
  writeFileSync(join(home, "in.png"), png(2, 2));
  await assert.rejects(
    () => tool("imagerouter_edit").execute("id", { images: [join(home, "in.png")], prompt: "x", mask: join(home, "in.png") }, undefined, undefined, scriptedUi([])),
    /does not support masks/
  );
  config.writeConfig({ model: "google/imagen-4" }); // edit ✗
  await assert.rejects(() => tool("imagerouter_edit").execute("id", { images: [join(home, "in.png")], prompt: "x" }, undefined, undefined, scriptedUi([])), /cannot edit images/);
  config.writeConfig({ model: "test/test" });
});
await test("edit: missing/non-image input fails before any request", async () => {
  await assert.rejects(() => tool("imagerouter_edit").execute("id", { images: [join(home, "nope.png")], prompt: "x" }, undefined, undefined, scriptedUi([])), /not found/);
  await assert.rejects(() => tool("imagerouter_edit").execute("id", { images: [], prompt: "x" }, undefined, undefined, scriptedUi([])), /at least one/);
});

section("command");
await test("completions: subcommands and live model ids", async () => {
  const c = cmd();
  assert.deepEqual((await c.getArgumentCompletions("")).map((i) => i.value), ["status", "key ", "model ", "output "]);
  assert.deepEqual((await c.getArgumentCompletions("mod")).map((i) => i.value), ["model "]);
  const models = await c.getArgumentCompletions("model klein");
  assert.ok(models.length >= 2 && models.every((i) => i.value.startsWith("model ") && i.value.includes("klein")), JSON.stringify(models.slice(0, 3)));
  assert.ok(models.length <= 50);
});
await test("/imagerouter key <k> sets the key without UI", async () => {
  config.writeConfig({ apiKey: "", model: "" });
  const ctx = { mode: "print", hasUI: false, cwd: home, ui: {}, signal: undefined };
  await cmd().handler("key " + "b".repeat(64), ctx);
  assert.equal(config.readConfig().apiKey, "b".repeat(64));
  assert.equal(config.readConfig().model, undefined);
});
await test("/imagerouter model <id> (no UI) accepts an exact id and warns on an unknown one", async () => {
  const ctx = { mode: "print", hasUI: false, cwd: home, stderr: [], ui: {}, signal: undefined };
  const chunks = [];
  const origWrite = process.stderr.write.bind(process.stderr);
  process.stderr.write = (s) => { chunks.push(s); return true; };
  try {
    await cmd().handler("model test/test", ctx);
    assert.equal(config.readConfig().model, "test/test");
    await cmd().handler("model no/such-model", ctx);
    assert.equal(config.readConfig().model, "no/such-model");
  } finally {
    process.stderr.write = origWrite;
  }
  assert.match(chunks.join(""), /Model set: no\/such-model \(not in catalog\)/);
});
await test("first-run wizard: key → model (typed) → menu → Done", async () => {
  config.writeConfig({ apiKey: "", model: "" });
  const ctx = scriptedUi([
    { kind: "input", answer: "c".repeat(64) },           // key
    { kind: "select", answer: "Type a model id" },       // how
    { kind: "input", answer: "Test/Test" },              // typed (case-insensitive exact)
    { kind: "select", answer: "Done" },
  ]);
  notifications.length = 0;
  await cmd().handler("", ctx);
  const cfg = config.readConfig();
  assert.equal(cfg.apiKey, "c".repeat(64));
  assert.equal(cfg.model, "test/test");
  assert.match(notifications.at(-1).message, /ImageRouter — model: test\/test/);
  assert.equal(ctx.log.filter((l) => l.startsWith("select")).length, 2);
});
await test("wizard: pick from the live catalog; Esc cancels cleanly", async () => {
  config.writeConfig({ apiKey: "c".repeat(64), model: "" });
  let ctx = scriptedUi([
    { kind: "select", answer: (_title, options) => options.find((o) => o.startsWith("Pick from")) },
    { kind: "select", answer: undefined },
  ]);
  await cmd().handler("", ctx);
  assert.equal(config.readConfig().model, undefined, "Esc in the picker leaves the model unset");
  const catalog = await api.fetchImageModelCatalog();
  const n = Object.keys(catalog).length;
  ctx = scriptedUi([
    { kind: "select", answer: (_title, options) => options.find((o) => o.startsWith("Pick from")) },
    { kind: "select", answer: (_title, options) => options.find((o) => o.startsWith("black-forest-labs/FLUX-2-klein-4b —")) },
    { kind: "select", answer: "Done" },
  ]);
  await cmd().handler("", ctx);
  assert.equal(config.readConfig().model, "black-forest-labs/FLUX-2-klein-4b");
});
await test("/imagerouter status and unknown argument", async () => {
  const ctx = scriptedUi([]);
  await cmd().handler("status", ctx);
  assert.match(notifications.at(-1).message, /key: cccc…cccc/);
  await cmd().handler("frobnicate", ctx);
  assert.equal(notifications.at(-1).kind, "warning");
});

if (live) {
  const key = process.env.IMAGEROUTER_TEST_KEY;
  if (!key) throw new Error("--live needs IMAGEROUTER_TEST_KEY");
  section("LIVE: generate + edit through the extension (test/test, free)");
  config.writeConfig({ apiKey: key, model: "test/test", outputDir: join(home, "live-out") });
  let saved;
  await test("imagerouter_generate: saves a file, returns a preview image block, reports cost", async () => {
    const updates = [];
    const res = await tool("imagerouter_generate").execute("id", { prompt: "a red apple on a wooden table, soft light" }, undefined, (u) => updates.push(u), scriptedUi([]));
    assert.equal(updates.length, 1, "one progress update");
    assert.match(updates[0].content[0].text, /Generating 1 image with test\/test/);
    const text = res.content.find((c) => c.type === "text").text;
    const img = res.content.find((c) => c.type === "image");
    assert.match(text, /^Saved: .*\/live-out\/\d{8}-\d{6}_test_a-red-apple-on-a-wooden-table-soft-light\.(png|jpg|webp)$/m);
    assert.match(text, /1024x1024 \w+ · cost \$0 \(free\)/);
    assert.ok(img, "preview block present");
    assert.ok(["image/jpeg", "image/png", "image/webp"].includes(img.mimeType));
    assert.ok(img.data.length < 1_600_000, `preview b64 size ${img.data.length}`);
    saved = res.details.paths[0];
    assert.ok(existsSync(saved));
    assert.equal(res.details.width, 1024);
    assert.equal(res.details.cost, 0);
    console.log(`      saved ${saved} (${statSync(saved).size} bytes), preview ${img.mimeType} ${(img.data.length * 3) / 4 / 1024 | 0} KB`);
  });
  await test("imagerouter_edit: consumes the saved file, handles a leading '@' and a relative path", async () => {
    const res = await tool("imagerouter_edit").execute("id", { images: ["@" + saved.replace(home + "/", "")], prompt: "make it a watercolour" }, undefined, undefined, { ...scriptedUi([]), cwd: home });
    const text = res.content.find((c) => c.type === "text").text;
    assert.match(text, /^Saved: .*_test_make-it-a-watercolour\.\w+$/m);
    assert.ok(existsSync(res.details.paths[0]));
    assert.equal(res.content.filter((c) => c.type === "image").length, 1);
    console.log(`      saved ${res.details.paths[0]}`);
  });
  await test("a real API error surfaces with the provider's message (bad key)", async () => {
    config.writeConfig({ apiKey: "0".repeat(64) });
    await assert.rejects(() => tool("imagerouter_generate").execute("id", { prompt: "x" }, undefined, undefined, scriptedUi([])), (err) => {
      assert.ok(err instanceof api.ImageRouterError, String(err));
      console.log(`      provider said: ${err.message}`);
      return true;
    });
  });
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
