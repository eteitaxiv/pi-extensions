/**
 * pi Knowledge Extension
 *
 * A curated, hierarchical knowledge base of markdown files under
 * ~/.agents/knowledge, managed entirely by the agent.
 *
 * Design rules:
 *   - Discovery is tree-first: knowledge_list renders a tree (paths, word
 *     budget, title). The agent selects what to read; it never bulk-reads.
 *   - Every file is hard-capped at 1000 words, enforced HERE — write and
 *     edit refuse to persist anything over the cap, so the limit is
 *     structural, not a convention.
 *   - Soft warning from 900 words so topics get split before hitting the wall.
 *   - Paths are knowledge-relative ("self-hosting/hel.md"), validated:
 *     relative only, no traversal, max 4 levels, .md enforced.
 *   - Knowledge is NOT a wiki: record the durable essence (tastes, prefs,
 *     setups, procedures, gotchas, pointers), not exhaustive detail. Anything
 *     cheaply re-retrievable (release dates, bios, reception history) stays
 *     out — a couple of sentences per item, not an essay.
 *   - Tree hygiene: the tree is injected into every system prompt, so every
 *     file costs context on EVERY turn. Fewer, denser files beat many thin
 *     ones — one file per TOPIC, not per item (fellow albums/paintings/games
 *     share one topical file). The injected tree is compact (path + title);
 *     knowledge_list shows word budgets.
 *
 * Tools:
 *   - knowledge_list   : tree view (structure + word budgets, no content)
 *   - knowledge_read   : read one selected file
 *   - knowledge_search : substring search, returns matching lines + paths only
 *   - knowledge_write  : create or replace a file (cap enforced)
 *   - knowledge_edit   : targeted oldText/newText edits (cap re-enforced)
 *   - knowledge_move   : move/rename a file
 *   - knowledge_delete : delete a file, or a directory with confirm=true
 *
 * Command:
 *   - /knowledge : show the knowledge tree
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

import {
  KnowledgeError,
  WORD_LIMIT,
  defaultRoot,
  renderTree,
  readKnowledge,
  searchFiles,
  writeKnowledge,
  editKnowledge,
  moveKnowledge,
  deleteKnowledge,
} from "./src/store.ts";

function textResult(text: string) {
  return { content: [{ type: "text" as const, text }], details: {} };
}

function errorResult(err: unknown) {
  const message = err instanceof KnowledgeError ? err.message : `Knowledge error: ${String(err)}`;
  return { content: [{ type: "text" as const, text: message }], details: {}, isError: true };
}

export default function (pi: ExtensionAPI) {
  const root = defaultRoot();

  // Inject the live knowledge tree into the system prompt as a dedicated
  // <knowledge_tree> section on every agent run. Sections are diffed between
  // runs, so tree changes reach the model as a transcript delta mid-session —
  // the model always sees the current tree without calling knowledge_list.
  // Rendered COMPACT (path + title, word counts only near the cap) because
  // this text is paid on every single turn.
  pi.on("before_agent_start", async (event) => {
    try {
      const tree = await renderTree(root, undefined, { compact: true });
      event.systemPromptOptions.sections.knowledge_tree =
        "Curated knowledge base (stable reference, managed with the knowledge_* tools). " +
        "Current tree — path — title:\n\n" +
        tree +
        "\nBefore answering substantively on a topic that matches a file above, read it with " +
        "knowledge_read and ground the answer in it. After substantive work, record stable, " +
        "reusable facts back with knowledge_write / knowledge_edit; episodic detail belongs " +
        "in Mnemosyne, not here. This section refreshes automatically as the tree changes.\n\n" +
        "WRITING RULES — knowledge is NOT a wiki: record the durable essence (tastes, " +
        "preferences, setups, procedures, gotchas, pointers), not exhaustive detail; anything " +
        "cheaply re-retrievable (release dates, biographies, reception history) stays out — a " +
        "couple of sentences per item, not an essay. And this tree is injected into every " +
        "system prompt, so every file costs context on every turn: prefer knowledge_edit to " +
        "extend an existing file over creating a new one; one file per TOPIC, not per item; " +
        "merge or delete files that drift below ~200 words; avoid single-file categories and " +
        "one-file subdirectories; keep titles short — the title is the tree line. When a topic " +
        "outgrows the " + WORD_LIMIT + "-word cap, split into a few dense sub-files, not many "
        "thin ones.";
    } catch {
      // Never block an agent run because the knowledge root is unreadable.
    }
  });

  pi.registerTool({
    name: "knowledge_list",
    label: "Knowledge: Tree",
    description:
      "Show the knowledge base as a tree: file paths, word budgets (limit " + WORD_LIMIT +
      "/file), and titles. No file contents. Always use this first to discover what exists, " +
      "then knowledge_read only the files the task needs.",
    parameters: Type.Object({
      category: Type.Optional(
        Type.String({
          description: 'Restrict the tree to one subtree, e.g. "music" or "gaming/visual-novels".',
        }),
      ),
    }),
    async execute(_id, params) {
      try {
        return textResult(await renderTree(root, params.category));
      } catch (err) {
        return errorResult(err);
      }
    },
  });

  pi.registerTool({
    name: "knowledge_read",
    label: "Knowledge: Read",
    description:
      'Read one knowledge file by its tree path, e.g. "self-hosting/hel.md". Returns the full ' +
      'content and word count. Select files from the knowledge_list tree; do not bulk-read. ' +
      'IMPORTANT: never use the generic read or bash tools on knowledge files — always this tool.',
    parameters: Type.Object({
      path: Type.String({ description: "Knowledge-relative path from the tree, e.g. music/baroque.md." }),
    }),
    async execute(_id, params) {
      try {
        const f = await readKnowledge(root, params.path);
        const header = `${f.rel} · ${f.words}/${WORD_LIMIT} words (${Math.round((f.words / WORD_LIMIT) * 100)}%)` +
          (f.title ? ` · ${f.title}` : "") + "\n\n";
        return textResult(header + f.content);
      } catch (err) {
        return errorResult(err);
      }
    },
  });

  pi.registerTool({
    name: "knowledge_search",
    label: "Knowledge: Search",
    description:
      "Case-insensitive substring search across knowledge files. Returns matching lines with " +
      "file paths and line numbers only — never whole files. Then knowledge_read the hits that matter.",
    parameters: Type.Object({
      query: Type.String({ description: "Substring to search for." }),
      category: Type.Optional(
        Type.String({ description: "Restrict search to one subtree, e.g. 'music'." }),
      ),
      limit: Type.Optional(
        Type.Number({
          description: "Max matching lines to return (default 50, max 200).",
          minimum: 1,
          maximum: 200,
        }),
      ),
    }),
    async execute(_id, params) {
      try {
        const { hits, truncated, filesScanned } = await searchFiles(root, params.query, {
          category: params.category,
          limit: params.limit,
        });
        if (hits.length === 0) {
          return textResult(`No matches for "${params.query}" across ${filesScanned} files.`);
        }
        const byFile = new Map<string, string[]>();
        for (const hit of hits) {
          const list = byFile.get(hit.rel) ?? [];
          list.push(`  L${hit.line}: ${hit.text}`);
          byFile.set(hit.rel, list);
        }
        let out = "";
        for (const [rel, lines] of byFile) {
          out += `${rel} (${lines.length} match${lines.length === 1 ? "" : "es"})\n${lines.join("\n")}\n\n`;
        }
        out += `${hits.length} matching line${hits.length === 1 ? "" : "s"} in ` +
          `${byFile.size} file${byFile.size === 1 ? "" : "s"} (scanned ${filesScanned})` +
          (truncated ? " — truncated, refine the query or raise limit" : "");
        return textResult(out);
      } catch (err) {
        return errorResult(err);
      }
    },
  });

  pi.registerTool({
    name: "knowledge_write",
    label: "Knowledge: Write",
    description:
      "Create or replace a knowledge file. Hard-capped at " + WORD_LIMIT + " words: over-limit " +
      "writes are refused, so split large topics into multiple files instead. IMPORTANT: never " +
      "create or modify knowledge files with the generic write tool or bash — always this tool " +
      "or knowledge_edit, so the word cap and path validation apply. Start the file " +
      'with a "# Title" heading — it becomes the title shown in the tree. TREE HYGIENE: the ' +
      "whole tree is injected into every system prompt, so every new file is permanent context " +
      "cost on every turn — and knowledge is NOT a wiki: record the durable essence, not " +
      "re-retrievable detail (a couple of sentences per item suffice). Before creating a file, " +
      "extend an existing one with knowledge_edit when the topic matches; one file per topic, " +
      "not per item; keep titles short.",
    parameters: Type.Object({
      path: Type.String({
        description: "Knowledge-relative path, e.g. self-hosting/hel.md (max 4 levels, .md enforced).",
      }),
      content: Type.String({ description: "Full file content in markdown." }),
    }),
    async execute(_id, params) {
      try {
        const r = await writeKnowledge(root, params.path, params.content);
        const verb = r.created ? "Created" : "Replaced";
        let out = `${verb} ${r.rel} · ${r.words}/${WORD_LIMIT} words (${r.pct}%)`;
        if (r.warn) {
          out += `\nWarning: within ${WORD_LIMIT - r.words} words of the hard limit. ` +
            `Consider splitting this topic into sub-files soon.`;
        }
        return textResult(out);
      } catch (err) {
        return errorResult(err);
      }
    },
  });

  pi.registerTool({
    name: "knowledge_edit",
    label: "Knowledge: Edit",
    description:
      "Apply targeted text replacements to a knowledge file. Each oldText must occur exactly " +
      "once (include surrounding context to disambiguate). All edits apply atomically, and the " +
      WORD_LIMIT + "-word cap is re-checked — an over-limit result is refused untouched. " +
      "PREFERRED update path: extending an existing file keeps the tree (and the system prompt) " +
      "small — reach for knowledge_write only for genuinely new topics.",
    parameters: Type.Object({
      path: Type.String({ description: "Knowledge-relative path, e.g. music/baroque.md." }),
      edits: Type.Array(
        Type.Object({
          oldText: Type.String({ description: "Exact text to replace (must be unique in the file)." }),
          newText: Type.String({ description: "Replacement text." }),
        }),
        { description: "One or more replacements, applied in order." },
      ),
    }),
    async execute(_id, params) {
      try {
        const r = await editKnowledge(root, params.path, params.edits);
        let out = `Edited ${r.rel} · ${r.applied} change${r.applied === 1 ? "" : "s"} applied · ` +
          `${r.words}/${WORD_LIMIT} words (${r.pct}%)`;
        if (r.warn) {
          out += `\nWarning: within ${WORD_LIMIT - r.words} words of the hard limit.`;
        }
        return textResult(out);
      } catch (err) {
        return errorResult(err);
      }
    },
  });

  pi.registerTool({
    name: "knowledge_move",
    label: "Knowledge: Move",
    description: "Move or rename a knowledge file. The destination must not already exist.",
    parameters: Type.Object({
      from: Type.String({ description: "Current knowledge-relative path." }),
      to: Type.String({ description: "New knowledge-relative path." }),
    }),
    async execute(_id, params) {
      try {
        const r = await moveKnowledge(root, params.from, params.to);
        return textResult(`Moved ${r.from} → ${r.to} (${r.words} words)`);
      } catch (err) {
        return errorResult(err);
      }
    },
  });

  pi.registerTool({
    name: "knowledge_delete",
    label: "Knowledge: Delete",
    description:
      "Delete a knowledge file, or a whole category directory when confirm=true. Directory " +
      "deletion removes every file inside it and cannot be undone.",
    parameters: Type.Object({
      path: Type.String({ description: "File path, or directory path to remove with confirm=true." }),
      confirm: Type.Optional(
        Type.Boolean({
          description: "Required true when deleting a directory (with all files inside).",
        }),
      ),
    }),
    async execute(_id, params) {
      try {
        const r = await deleteKnowledge(root, params.path, params.confirm === true);
        if (r.wasDir) {
          return textResult(`Deleted directory ${r.deleted}/ and ${r.files} file${r.files === 1 ? "" : "s"} inside.`);
        }
        return textResult(`Deleted ${r.deleted}.`);
      } catch (err) {
        return errorResult(err);
      }
    },
  });

  pi.registerCommand("knowledge", {
    description: "Show the knowledge base tree",
    handler: async (_args, ctx) => {
      try {
        const tree = await renderTree(root);
        if (ctx.hasUI) ctx.ui.notify(tree, "info");
        else process.stdout.write(`${tree}\n`);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (ctx.hasUI) ctx.ui.notify(message, "error");
        else process.stderr.write(`${message}\n`);
      }
    },
  });
}
