import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { loadAgents, type AgentDef } from "../src/agents.ts";
import { EXAMPLE_NAMES, deleteAgent, installExample, resolveExamplesDir } from "../src/lifecycle.ts";

let root: string;
let agentsDir: string;
let examplesDir: string;

const SYNTHETIC_EXAMPLES: Record<string, string> = {
  quill: "---\nname: quill\ndescription: Synthetic essayist\ntools: read, write\noutputMaxBytes: 4096\n---\nWrite synthetic essays.\n",
  anvil: "---\nname: anvil\ndescription: Synthetic engineer\n---\nMake synthetic changes.\n",
};

const writeExamples = (): void => {
  for (const [name, content] of Object.entries(SYNTHETIC_EXAMPLES)) writeFileSync(join(examplesDir, `${name}.md`), content);
  writeFileSync(join(examplesDir, "notes.txt"), "not an example");
  mkdirSync(join(examplesDir, "nested"));
  writeFileSync(join(examplesDir, "nested", "quill.md"), "---\nname: quill\ndescription: Nested decoy\n---\nDecoy.\n");
};

before(() => {
  root = mkdtempSync(join(tmpdir(), "pi-ete-specialists-lifecycle-"));
  agentsDir = join(root, "agents");
  examplesDir = join(root, "examples");
  mkdirSync(examplesDir);
  writeExamples();
});

after(() => {
  rmSync(root, { recursive: true, force: true });
});

const loadSingle = (name: string): AgentDef => {
  const agents = loadAgents(agentsDir, () => {});
  const agent = agents.find((candidate) => candidate.name === name);
  assert.ok(agent, `${name} should be loaded`);
  return agent;
};

test("installExample copies an example and creates the agents directory when missing", () => {
  assert.equal(existsSync(agentsDir), false);
  const result = installExample(agentsDir, "quill", examplesDir);
  assert.deepEqual(result, { ok: true, name: "quill", path: join(agentsDir, "quill.md") });
  assert.equal(readFileSync(join(agentsDir, "quill.md"), "utf8"), SYNTHETIC_EXAMPLES.quill);
  assert.deepEqual(EXAMPLE_NAMES, ["quill", "anvil"]);
});

test("installExample accepts the example name case-insensitively but installs under the canonical name", () => {
  const result = installExample(agentsDir, " Anvil ", examplesDir);
  assert.equal(result.ok, true);
  assert.equal(result.ok && result.path, join(agentsDir, "anvil.md"));
});

test("installExample never overwrites an existing file", () => {
  writeFileSync(join(agentsDir, "quill.md"), "---\nname: quill\ndescription: My own Quill\n---\nCustom prompt.\n");
  const result = installExample(agentsDir, "quill", examplesDir);
  assert.equal(result.ok, false);
  assert.equal(!result.ok && result.reason, "exists");
  assert.match(!result.ok && result.message, /nothing was overwritten.*\/specialist delete quill --yes/);
  assert.match(readFileSync(join(agentsDir, "quill.md"), "utf8"), /My own Quill/);
});

test("installExample rejects unknown examples, traversal attempts, and stray suffixes", () => {
  const before = readdirSync(agentsDir).sort();
  for (const example of ["../agents/quill", "nested/quill", "..", "quill.md", "notes", "", "  ", "oracle"]) {
    const result = installExample(agentsDir, example, examplesDir);
    assert.equal(result.ok, false, example);
    assert.equal(!result.ok && result.reason, "unknown-example", example);
    assert.match(!result.ok && result.message, /Available examples: quill, anvil/);
  }
  assert.deepEqual(readdirSync(agentsDir).sort(), before);
});

test("installExample reports a missing packaged example instead of writing anything", () => {
  const result = installExample(agentsDir, "anvil", join(root, "empty-examples"));
  assert.equal(result.ok, false);
  assert.equal(!result.ok && result.reason, "missing-example");
  mkdirSync(join(root, "empty-examples"));
  mkdirSync(join(root, "empty-examples", "anvil.md"));
  const directory = installExample(agentsDir, "anvil", join(root, "empty-examples"));
  assert.equal(directory.ok, false);
  assert.equal(!directory.ok && directory.reason, "missing-example");
});

test("installExample reports an unusable agents directory as an I/O error", () => {
  const notADirectory = join(root, "file-not-dir");
  writeFileSync(notADirectory, "plain file");
  const result = installExample(notADirectory, "anvil", examplesDir);
  assert.equal(result.ok, false);
  assert.equal(!result.ok && result.reason, "io-error");
  assert.equal(readFileSync(notADirectory, "utf8"), "plain file");
});

test("deleteAgent removes a loaded definition inside the agents directory", () => {
  const agent = loadSingle("anvil");
  const result = deleteAgent(agentsDir, agent);
  assert.deepEqual(result, { ok: true, name: "anvil", path: join(agentsDir, "anvil.md") });
  assert.equal(existsSync(join(agentsDir, "anvil.md")), false);
  assert.equal(existsSync(join(agentsDir, "quill.md")), true, "other definitions are untouched");
});

test("deleteAgent refuses definitions that were not loaded from the configured agents directory", () => {
  const elsewhere = join(root, "elsewhere");
  mkdirSync(elsewhere);
  writeFileSync(join(elsewhere, "quill.md"), SYNTHETIC_EXAMPLES.quill);
  const [outside] = loadAgents(elsewhere, () => {});
  const result = deleteAgent(agentsDir, outside);
  assert.equal(result.ok, false);
  assert.equal(!result.ok && result.reason, "outside-agents-dir");
  assert.equal(existsSync(join(elsewhere, "quill.md")), true);
  assert.equal(existsSync(join(agentsDir, "quill.md")), true);
});

test("deleteAgent refuses invalid names, missing files, and directories", () => {
  const quill = loadSingle("quill");
  const invalid = deleteAgent(agentsDir, { ...quill, name: "../quill", sourcePath: join(root, "elsewhere", "quill.md") });
  assert.equal(invalid.ok, false);
  assert.equal(!invalid.ok && invalid.reason, "invalid-name");

  mkdirSync(join(agentsDir, "folder.md"));
  const directory = deleteAgent(agentsDir, {
    name: "folder",
    label: "Folder",
    description: "A directory posing as a definition",
    systemPrompt: "",
    outputMaxBytes: 16_000,
    sourcePath: join(agentsDir, "folder.md"),
  });
  assert.equal(directory.ok, false);
  assert.equal(!directory.ok && directory.reason, "not-a-file");
  assert.equal(existsSync(join(agentsDir, "folder.md")), true);

  writeFileSync(join(agentsDir, "ghost.md"), SYNTHETIC_EXAMPLES.quill.replace("quill", "ghost"));
  const ghost = loadSingle("ghost");
  rmSync(join(agentsDir, "ghost.md"));
  const missing = deleteAgent(agentsDir, ghost);
  assert.equal(missing.ok, false);
  assert.equal(!missing.ok && missing.reason, "missing");
});

test("deleteAgent removes the file a specialist was loaded from even when its file name differs from its name", () => {
  writeFileSync(join(agentsDir, "my-essayist.md"), "---\nname: essayist\ndescription: Renamed file\n---\nPrompt.\n");
  const agent = loadSingle("essayist");
  assert.equal(agent.sourcePath, join(agentsDir, "my-essayist.md"));
  const result = deleteAgent(agentsDir, agent);
  assert.deepEqual(result, { ok: true, name: "essayist", path: join(agentsDir, "my-essayist.md") });
  assert.equal(existsSync(join(agentsDir, "my-essayist.md")), false);
});

test("deleteAgent unlinks a symlinked definition without touching its target", (t) => {
  const target = join(root, "kept-outside.md");
  writeFileSync(target, SYNTHETIC_EXAMPLES.quill.replace("quill", "linked"));
  try {
    symlinkSync(target, join(agentsDir, "linked.md"));
  } catch (error) {
    t.skip(`symlinks unavailable: ${(error as Error).message}`);
    return;
  }
  const linked = loadSingle("linked");
  const result = deleteAgent(agentsDir, linked);
  assert.equal(result.ok, true);
  assert.equal(existsSync(join(agentsDir, "linked.md")), false);
  assert.equal(existsSync(target), true);
});

test("deleteAgent works through a symlinked agents directory but keeps containment", (t) => {
  const realDir = join(root, "real-agents");
  const link = join(root, "linked-agents");
  mkdirSync(realDir);
  writeFileSync(join(realDir, "anvil.md"), SYNTHETIC_EXAMPLES.anvil);
  try {
    symlinkSync(realDir, link);
  } catch (error) {
    t.skip(`symlinks unavailable: ${(error as Error).message}`);
    return;
  }
  const [agent] = loadAgents(link, () => {});
  assert.equal(agent.sourcePath.startsWith(link), true);
  const result = deleteAgent(link, agent);
  assert.equal(result.ok, true);
  assert.equal(existsSync(join(realDir, "anvil.md")), false);
});

test("packaged examples install into a temporary agents directory and load without a hard-coded model", () => {
  const dir = join(root, "packaged-agents");
  const installed = EXAMPLE_NAMES.map((name) => installExample(dir, name, resolveExamplesDir()));
  for (const result of installed) {
    assert.equal(result.ok, true, JSON.stringify(result));
  }
  const agents = loadAgents(dir, () => {});
  assert.deepEqual(agents.map((agent) => agent.name), ["anvil", "quill"]);
  for (const agent of agents) {
    assert.ok(agent.description.length > 20);
    assert.ok(agent.systemPrompt.length > 500, `${agent.name} prompt should be complete`);
    assert.equal(agent.model, undefined, `${agent.name} must not pin a model`);
    assert.ok(agent.outputMaxBytes >= 512);
  }
  assert.ok(agents.find((agent) => agent.name === "quill")?.tools?.includes("web_search"));
  assert.deepEqual(agents.find((agent) => agent.name === "anvil")?.tools, ["read", "write", "edit", "bash", "todo"]);
});
