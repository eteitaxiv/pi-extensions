import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

import {
  DEFAULT_OUTPUT_MAX_BYTES,
  loadAgents,
  parseAgentFile,
  parseOutputLimit,
  parseToolList,
  resolveAgentsDir,
  specialistFilePath,
} from "../src/agents.ts";

let tempDir: string;

before(() => {
  tempDir = mkdtempSync(join(tmpdir(), "pi-ete-specialists-agents-"));
});

after(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

const definition = (frontmatter: string, body = "You are a test specialist."): string =>
  `---\n${frontmatter}\n---\n${body}\n`;

test("parseAgentFile reads frontmatter, strips surrounding quotes, and returns the body", () => {
  const parsed = parseAgentFile('---\r\nname: quill\r\ndescription: "Essays: long and dry"\r\nnote: ignored\r\n---\r\nLine one.\r\nLine two.\r\n');
  assert.ok(parsed);
  assert.deepEqual(parsed.data, { name: "quill", description: "Essays: long and dry", note: "ignored" });
  assert.equal(parsed.body, "Line one.\r\nLine two.");

  const single = parseAgentFile("---\nmodel: 'provider/model-id'\n---\nBody");
  assert.equal(single?.data.model, "provider/model-id");
  assert.equal(single?.body, "Body");
});

test("parseAgentFile rejects files without frontmatter or with an empty body", () => {
  assert.equal(parseAgentFile("No frontmatter here."), undefined);
  assert.equal(parseAgentFile("---\nname: quill\n---\n   \n"), undefined);
  assert.equal(parseAgentFile(""), undefined);
});

test("parseToolList splits, trims, and drops empty entries; parseOutputLimit enforces its floor", () => {
  assert.deepEqual(parseToolList(" read, write ,,todo"), ["read", "write", "todo"]);
  assert.equal(parseToolList(" , "), undefined);
  assert.equal(parseToolList(undefined), undefined);
  assert.equal(parseOutputLimit("20000"), 20_000);
  assert.equal(parseOutputLimit("102400"), 102_400);
  assert.equal(parseOutputLimit("7000.9"), 7_000);
  assert.equal(parseOutputLimit("511"), DEFAULT_OUTPUT_MAX_BYTES);
  assert.equal(parseOutputLimit("not a number"), DEFAULT_OUTPUT_MAX_BYTES);
  assert.equal(parseOutputLimit(undefined), DEFAULT_OUTPUT_MAX_BYTES);
});

test("resolveAgentsDir honours PI_SPECIALISTS_AGENTS_DIR and falls back to ~/.agents", () => {
  assert.equal(resolveAgentsDir({}), join(homedir(), ".agents"));
  assert.equal(resolveAgentsDir({ PI_SPECIALISTS_AGENTS_DIR: "   " }), join(homedir(), ".agents"));
  assert.equal(resolveAgentsDir({ PI_SPECIALISTS_AGENTS_DIR: join(tempDir, "agents") }), join(tempDir, "agents"));
  assert.equal(resolveAgentsDir({ PI_SPECIALISTS_AGENTS_DIR: `${tempDir}/agents/../other` }), join(tempDir, "other"));
});

test("specialistFilePath accepts bare names and refuses separators, traversal, and hidden names", () => {
  const dir = join(tempDir, "agents");
  assert.equal(specialistFilePath(dir, "quill"), join(dir, "quill.md"));
  assert.equal(specialistFilePath(dir, "build-2"), join(dir, "build-2.md"));
  for (const name of ["../quill", "quill/../../escape", "sub/quill", ".hidden", "quill.md", "", "1quill", "quill"]) {
    if (name === "quill") continue;
    assert.equal(specialistFilePath(dir, name), undefined, name);
  }
});

test("loadAgents loads valid definitions in file-name order and reports every skipped file", () => {
  const dir = join(tempDir, "mixed");
  mkdirSync(dir);
  writeFileSync(join(dir, "b.md"), definition("name: essayist\ndescription: Writes essays\ntools: read, write\nmodel: provider/model-id\nthinking: high\noutputMaxBytes: 20000"));
  writeFileSync(join(dir, "a.md"), definition("description: Fixes things"));
  writeFileSync(join(dir, "c.md"), definition("name: essayist\ndescription: Duplicate of b.md"));
  writeFileSync(join(dir, "d.md"), definition("name: bad name\ndescription: Invalid name"));
  writeFileSync(join(dir, "e.md"), definition("name: nodesc"));
  writeFileSync(join(dir, "f.md"), "---\nname: empty\n---\n");
  writeFileSync(join(dir, "g.md"), "No frontmatter.");
  writeFileSync(join(dir, "notes.txt"), "ignored");

  const warnings: string[] = [];
  const agents = loadAgents(dir, (message) => warnings.push(message));

  assert.deepEqual(agents.map((agent) => agent.name), ["a", "essayist"]);
  const [fromFileName, fromFrontmatter] = agents;
  assert.equal(fromFileName.label, "A");
  assert.equal(fromFileName.sourcePath, join(dir, "a.md"));
  assert.equal(fromFileName.tools, undefined);
  assert.equal(fromFileName.model, undefined);
  assert.equal(fromFileName.thinking, undefined);
  assert.equal(fromFileName.outputMaxBytes, DEFAULT_OUTPUT_MAX_BYTES);
  assert.equal(fromFrontmatter.label, "Essayist");
  assert.equal(fromFrontmatter.description, "Writes essays");
  assert.equal(fromFrontmatter.systemPrompt, "You are a test specialist.");
  assert.deepEqual(fromFrontmatter.tools, ["read", "write"]);
  assert.equal(fromFrontmatter.model, "provider/model-id");
  assert.equal(fromFrontmatter.thinking, "high");
  assert.equal(fromFrontmatter.outputMaxBytes, 20_000);

  assert.equal(warnings.length, 5);
  assert.match(warnings[0], /c\.md: duplicate agent name 'essayist'/);
  assert.match(warnings[1], /d\.md: invalid agent name 'bad name'/);
  assert.match(warnings[2], /e\.md: missing frontmatter description/);
  assert.match(warnings[3], /f\.md: missing frontmatter or empty prompt body/);
  assert.match(warnings[4], /g\.md: missing frontmatter or empty prompt body/);
});

test("loadAgents returns nothing for a missing directory", () => {
  assert.deepEqual(loadAgents(join(tempDir, "does-not-exist"), () => assert.fail("no warning expected")), []);
});
