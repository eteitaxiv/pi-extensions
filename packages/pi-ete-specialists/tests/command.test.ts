import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { loadAgents, type AgentDef } from "../src/agents.ts";
import { createSpecialistCommand, RELOAD_HINT } from "../src/command.ts";

let root: string;
let agentsDir: string;
let examplesDir: string;

const EXAMPLE = "---\nname: quill\ndescription: Synthetic essayist\n---\nWrite synthetic essays.\n";

const DEFINITIONS: Record<string, string> = {
  "quill.md": EXAMPLE,
  "anvil.md": "---\nname: anvil\ndescription: Synthetic engineer\n---\nMake synthetic changes.\n",
};

before(() => {
  root = mkdtempSync(join(tmpdir(), "pi-ete-specialists-command-"));
  agentsDir = join(root, "agents");
  examplesDir = join(root, "examples");
  mkdirSync(agentsDir);
  mkdirSync(examplesDir);
  for (const [file, content] of Object.entries(DEFINITIONS)) writeFileSync(join(agentsDir, file), content);
  for (const name of ["quill", "anvil"]) writeFileSync(join(examplesDir, `${name}.md`), EXAMPLE.replace("quill", name));
});

after(() => {
  rmSync(root, { recursive: true, force: true });
});

type Notice = { message: string; type: string | undefined };

function harness(options: { hasUI?: boolean; confirm?: boolean; agents?: AgentDef[]; rosterDir?: string; dir?: string } = {}) {
  const dir = options.dir ?? agentsDir;
  const notices: Notice[] = [];
  const sent: string[] = [];
  const confirmations: { title: string; message: string }[] = [];
  const overlays: (string | undefined)[] = [];
  const agents = [...(options.agents ?? loadAgents(options.rosterDir ?? agentsDir, () => {}))];
  const state = { hasUI: options.hasUI ?? false, confirm: options.confirm ?? false };
  const ctx = {
    get hasUI() { return state.hasUI; },
    ui: {
      notify: (message: string, type?: string) => notices.push({ message, type }),
      confirm: async (title: string, message: string) => {
        confirmations.push({ title, message });
        return state.confirm;
      },
      custom: async (_factory: unknown, _options?: unknown) => {
        overlays.push(undefined);
        return null;
      },
    },
  };
  const command = createSpecialistCommand({ agents, agentsDir: dir, examplesDir, sendUserMessage: (content) => sent.push(content) });
  return {
    run: (args: string) => command.handler(args, ctx as never),
    notices,
    sent,
    confirmations,
    overlays,
    agents,
    state,
    last: () => notices[notices.length - 1],
  };
}

test("/specialist lists the roster without a UI and opens the overlay with one", async () => {
  const plain = harness();
  await plain.run("");
  await plain.run("   ");
  assert.deepEqual(plain.notices, [
    { message: "Specialists: anvil, quill", type: "info" },
    { message: "Specialists: anvil, quill", type: "info" },
  ]);
  assert.equal(plain.overlays.length, 0);

  const ui = harness({ hasUI: true });
  await ui.run("");
  assert.equal(ui.overlays.length, 1);
  assert.equal(ui.notices.length, 0);
});

test("/specialist <name> prints the description without a UI, opens the prompt with one, and rejects unknown names", async () => {
  const plain = harness();
  await plain.run("quill");
  await plain.run("ANVIL");
  await plain.run("oracle explain things");
  assert.deepEqual(plain.notices, [
    { message: "quill: Synthetic essayist", type: "info" },
    { message: "anvil: Synthetic engineer", type: "info" },
    { message: "No specialist named 'oracle'. Loaded: anvil, quill", type: "error" },
  ]);

  const ui = harness({ hasUI: true });
  await ui.run("Quill");
  assert.equal(ui.overlays.length, 1);
  assert.equal(ui.notices.length, 0);
});

test("/specialist <name> <task> and /specialist run <name> <task> steer the assistant to the tool", async () => {
  const h = harness();
  await h.run("quill   Explain   tides ");
  await h.run("run anvil Add a regression test");
  assert.deepEqual(h.sent, [
    "Call the quill tool now with task: Explain tides",
    "Call the anvil tool now with task: Add a regression test",
  ]);
  assert.equal(h.notices.length, 0);

  await h.run("run nobody do something");
  assert.match(h.last()?.message ?? "", /No specialist named 'nobody'/);
});

test("/specialist install-example copies the example, reports the path, and explains the reload requirement", async () => {
  const dir = join(root, "fresh-agents");
  const h = harness({ agents: [], dir });
  await h.run("install-example quill");
  const notice = h.last();
  assert.ok(notice);
  assert.equal(notice.type, "info");
  assert.equal(notice.message, `Installed quill at ${join(dir, "quill.md")}. ${RELOAD_HINT}`);
  assert.equal(readFileSync(join(dir, "quill.md"), "utf8"), EXAMPLE);
  assert.match(notice.message, /\/reload/);
  assert.match(notice.message, /restart/);
  assert.equal(h.agents.length, 0, "the roster does not change until reload");
});

test("/specialist install-example explains usage and never overwrites", async () => {
  const before = readFileSync(join(agentsDir, "anvil.md"), "utf8");

  const h = harness();
  await h.run("install-example");
  assert.equal(h.last()?.type, "warning");
  assert.match(h.last()?.message ?? "", /Usage: \/specialist install-example <quill\|anvil>/);

  await h.run("install-example quill anvil");
  assert.match(h.last()?.message ?? "", /Usage: \/specialist install-example/);

  await h.run("install-example oracle");
  assert.equal(h.last()?.type, "error");
  assert.match(h.last()?.message ?? "", /Unknown example 'oracle'. Available examples: quill, anvil/);

  await h.run("install-example anvil");
  assert.equal(h.last()?.type, "warning");
  assert.match(h.last()?.message ?? "", /already exists; nothing was overwritten/);
  assert.equal(readFileSync(join(agentsDir, "anvil.md"), "utf8"), before);
});

test("/specialist delete asks for confirmation in a UI session and keeps the file when declined", async () => {
  const declined = harness({ hasUI: true, confirm: false });
  await declined.run("delete quill");
  assert.equal(declined.confirmations.length, 1);
  assert.equal(declined.confirmations[0].title, "Delete specialist");
  assert.equal(declined.confirmations[0].message.split("\n")[0], `Delete ${join(agentsDir, "quill.md")}?`);
  assert.match(declined.confirmations[0].message, /disappears after \/reload or a restart/);
  assert.equal(declined.last()?.type, "info");
  assert.match(declined.last()?.message ?? "", /Cancelled; quill was kept/);
  assert.equal(existsSync(join(agentsDir, "quill.md")), true);
  assert.deepEqual(declined.agents.map((agent) => agent.name), ["anvil", "quill"]);

  const accepted = harness({ hasUI: true, confirm: true });
  await accepted.run("delete QUILL");
  assert.equal(accepted.confirmations.length, 1);
  assert.equal(existsSync(join(agentsDir, "quill.md")), false);
  assert.deepEqual(accepted.agents.map((agent) => agent.name), ["anvil"]);
  assert.equal(accepted.last()?.type, "info");
  assert.match(accepted.last()?.message ?? "", /^Deleted .*quill\.md\. The 'quill' tool stays registered until \/reload or a restart\.$/);

  writeFileSync(join(agentsDir, "quill.md"), DEFINITIONS["quill.md"]);
});

test("/specialist delete refuses to delete without confirmation when no UI is available", async () => {
  const h = harness();
  await h.run("delete quill");
  assert.equal(h.confirmations.length, 0);
  assert.equal(h.last()?.type, "warning");
  assert.match(h.last()?.message ?? "", /Refusing to delete 'quill' without confirmation/);
  assert.match(h.last()?.message ?? "", /\/specialist delete quill --yes/);
  assert.equal(existsSync(join(agentsDir, "quill.md")), true);
  assert.deepEqual(h.agents.map((agent) => agent.name), ["anvil", "quill"]);
});

test("/specialist delete <name> --yes deletes without a dialog and drops the specialist from the roster", async () => {
  for (const flag of ["--yes", "-y"]) {
    const h = harness();
    await h.run(`delete quill ${flag}`);
    assert.equal(h.confirmations.length, 0, flag);
    assert.equal(existsSync(join(agentsDir, "quill.md")), false, flag);
    assert.deepEqual(h.agents.map((agent) => agent.name), ["anvil"], flag);
    assert.match(h.last()?.message ?? "", /stays registered until \/reload or a restart/);
    writeFileSync(join(agentsDir, "quill.md"), DEFINITIONS["quill.md"]);
  }
});

test("/specialist delete rejects unknown names, foreign flags, and already-missing files", async () => {
  const before = readdirSync(agentsDir).sort();

  const h = harness();
  await h.run("delete");
  assert.equal(h.last()?.type, "warning");
  assert.match(h.last()?.message ?? "", /Usage: \/specialist delete <name> \[--yes\]/);
  await h.run("delete nobody --yes");
  assert.equal(h.last()?.type, "error");
  assert.match(h.last()?.message ?? "", /No loaded specialist named 'nobody'. Loaded: anvil, quill/);
  await h.run("delete ../quill --yes");
  assert.equal(h.last()?.type, "error");
  await h.run("delete quill --force");
  assert.equal(h.last()?.type, "warning");
  assert.match(h.last()?.message ?? "", /Usage: \/specialist delete/);
  assert.equal(existsSync(join(agentsDir, "quill.md")), true);
  assert.deepEqual(readdirSync(agentsDir).sort(), before);

  rmSync(join(agentsDir, "quill.md"));
  await h.run("delete quill --yes");
  assert.equal(h.last()?.type, "warning");
  assert.match(h.last()?.message ?? "", /does not exist; it will disappear from the roster after \/reload or a restart/);
  writeFileSync(join(agentsDir, "quill.md"), DEFINITIONS["quill.md"]);
});

test("every command remains available with an empty roster", async () => {
  const dir = join(root, "empty-roster");
  const h = harness({ agents: [], dir });
  await h.run("");
  assert.equal(h.last()?.message, "Specialists: (none)");
  await h.run("quill");
  assert.match(h.last()?.message ?? "", /Loaded: \(none\)/);
  await h.run("delete quill --yes");
  assert.match(h.last()?.message ?? "", /No loaded specialist named 'quill'/);
  await h.run("install-example anvil");
  assert.equal(h.last()?.type, "info");
  assert.equal(existsSync(join(dir, "anvil.md")), true);
});
