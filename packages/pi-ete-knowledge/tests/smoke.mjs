/**
 * Smoke test for the pi-knowledge store layer.
 * Runs against a throwaway directory via KNOWLEDGE_DIR.
 *   node tests/smoke.mjs
 */
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";

process.env.KNOWLEDGE_DIR = await mkdtemp(path.join(tmpdir(), "knowledge-test-"));
const root = process.env.KNOWLEDGE_DIR;

// Re-import after env is set (store reads env at call time, but be explicit)
const store = await import("../src/store.ts");
const {
  WORD_LIMIT,
  normalizeRel,
  writeKnowledge,
  readKnowledge,
  renderTree,
  searchFiles,
  editKnowledge,
  moveKnowledge,
  deleteKnowledge,
  KnowledgeError,
} = store;

let passed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ok - ${name}`);
  } catch (err) {
    console.error(`  FAIL - ${name}`);
    console.error(err);
    process.exitCode = 1;
  }
}

console.log(`Testing pi-knowledge store (root: ${root})`);

await test("normalizeRel appends .md and rejects traversal", () => {
  assert.equal(normalizeRel("music/baroque"), "music/baroque.md");
  assert.equal(normalizeRel("./music/baroque.md"), "music/baroque.md");
  assert.throws(() => normalizeRel("/etc/passwd"), KnowledgeError);
  assert.throws(() => normalizeRel("../outside"), KnowledgeError);
  assert.throws(() => normalizeRel("a/../../b"), KnowledgeError);
  assert.throws(() => normalizeRel(""), KnowledgeError);
  assert.throws(() => normalizeRel("a/b/c/d/e.md"), KnowledgeError); // depth 5
  assert.throws(() => normalizeRel("bad name.md"), KnowledgeError);
});

await test("write creates file, returns word count", async () => {
  const r = await writeKnowledge(root, "self-hosting/general.md", "# Self-Hosting Overview\n\nSome text here.");
  assert.equal(r.created, true);
  assert.equal(r.rel, "self-hosting/general.md");
  assert.equal(r.words, 6); // whitespace tokens, markdown markers included
});

await test("write enforces hard word limit", async () => {
  const big = "word ".repeat(WORD_LIMIT + 1).trim();
  await assert.rejects(() => writeKnowledge(root, "too-big.md", big), KnowledgeError);
});

await test("warn flag near limit", async () => {
  const near = "w ".repeat(WORD_LIMIT - 10).trim();
  const r = await writeKnowledge(root, "near-limit.md", near);
  assert.equal(r.warn, true);
  await rm(path.join(root, "near-limit.md"));
});

await test("read returns content and rejects unknown with suggestion", async () => {
  const f = await readKnowledge(root, "self-hosting/general");
  assert.match(f.content, /Self-Hosting Overview/);
  assert.equal(f.title, "Self-Hosting Overview");
  await assert.rejects(() => readKnowledge(root, "self-hosting/hel"), (err) => {
    assert.match(err.message, /category has: self-hosting\/general\.md/);
    return err instanceof KnowledgeError;
  });
  // same basename in another dir suggests a move target
  await writeKnowledge(root, "other/hel.md", "# Other Hel");
  await assert.rejects(() => readKnowledge(root, "self-hosting/hel"), (err) => {
    assert.match(err.message, /Did you mean "other\/hel\.md"/);
    return err instanceof KnowledgeError;
  });
  await rm(path.join(root, "other"), { recursive: true });
});

await test("tree renders structure with budgets, no content", async () => {
  await writeKnowledge(root, "music/baroque.md", "# Baroque Taste\n\nLikes Bach.");
  await writeKnowledge(root, "gaming/visual-novels/read.md", "# VN Reading List\n\n- Fate/stay night");
  const tree = await renderTree(root);
  assert.match(tree, /self-hosting\//);
  assert.match(tree, /baroque\.md · 5 words/);
  assert.match(tree, /Baroque Taste/);
  assert.match(tree, /3 files/);
  assert.ok(!tree.includes("Likes Bach"), "tree must not leak file content");
});

await test("search returns lines and paths, not files", async () => {
  const { hits } = await searchFiles(root, "bach");
  assert.equal(hits.length, 1);
  assert.equal(hits[0].rel, "music/baroque.md");
  assert.ok(hits[0].text.length < 200);
});

await test("edit applies unique replacement atomically", async () => {
  const r = await editKnowledge(root, "music/baroque.md", [
    { oldText: "Likes Bach.", newText: "Likes Bach and Telemann." },
  ]);
  assert.equal(r.applied, 1);
  const f = await readKnowledge(root, "music/baroque.md");
  assert.match(f.content, /Telemann/);
});

await test("edit rejects ambiguous and missing oldText, nothing applied", async () => {
  await writeKnowledge(root, "dup.md", "# Dup\n\ndup dup dup");
  await assert.rejects(
    () => editKnowledge(root, "dup.md", [{ oldText: "dup", newText: "x" }]),
    KnowledgeError,
  );
  const f = await readKnowledge(root, "dup.md");
  assert.match(f.content, /dup dup dup/);
  await assert.rejects(
    () => editKnowledge(root, "dup.md", [{ oldText: "not there", newText: "x" }]),
    KnowledgeError,
  );
});

await test("edit refuses results over the word limit", async () => {
  const words = "w ".repeat(WORD_LIMIT - 5).trim();
  await writeKnowledge(root, "cap-edit.md", "# Cap\n\n" + words);
  await assert.rejects(
    () => editKnowledge(root, "cap-edit.md", [
      { oldText: "# Cap\n", newText: "# Cap\n\n" + "x ".repeat(50) },
    ]),
    KnowledgeError,
  );
  const f = await readKnowledge(root, "cap-edit.md");
  assert.ok(f.words <= WORD_LIMIT);
});

await test("move relocates file and creates dirs", async () => {
  await moveKnowledge(root, "dup.md", "misc/dup2.md");
  const f = await readKnowledge(root, "misc/dup2.md");
  assert.match(f.content, /dup dup dup/);
  await assert.rejects(() => readKnowledge(root, "dup.md"), KnowledgeError);
});

await test("delete removes file and prunes empty dirs", async () => {
  await deleteKnowledge(root, "misc/dup2.md", false);
  await assert.rejects(() => readKnowledge(root, "misc/dup2.md"), KnowledgeError);
  // misc/ should have been pruned
  const tree = await renderTree(root);
  assert.ok(!tree.includes("misc/"), "empty dirs should be pruned");
});

await test("directory delete requires confirm", async () => {
  await assert.rejects(() => deleteKnowledge(root, "gaming", false), KnowledgeError);
  const r = await deleteKnowledge(root, "gaming", true);
  assert.equal(r.wasDir, true);
  assert.equal(r.files, 1);
  const tree = await renderTree(root);
  assert.ok(!tree.includes("visual-novels"));
});

await test("category-scoped list and search", async () => {
  const tree = await renderTree(root, "music");
  assert.match(tree, /baroque\.md/);
  assert.ok(!tree.includes("general.md"));
  const { hits } = await searchFiles(root, "Bach", { category: "self-hosting" });
  assert.equal(hits.length, 0);
});

// Regression guard: the suite used to test only store.ts, so a syntax error in
// index.ts (the file that actually ships) slipped through and broke pi's boot.
// Import it for real. typebox is a peer dep provided by the pi host; if it
// can't be resolved standalone we skip, but a PARSE error must always fail.
await test("index.ts loads (parse regression guard)", async () => {
  try {
    const mod = await import("../index.ts");
    assert.equal(typeof mod.default, "function");
  } catch (err) {
    const missingPeer =
      err?.code === "ERR_MODULE_NOT_FOUND" && /typebox|pi-coding-agent/.test(String(err.message));
    if (missingPeer) {
      console.log("  (skipped: peer deps not linked — run under pi or symlink typebox)");
      return;
    }
    throw err;
  }
});

console.log(
  process.exitCode ? `\n${passed} passed, FAILURES above` : `\nAll ${passed} tests passed.`,
);
await rm(root, { recursive: true, force: true });
