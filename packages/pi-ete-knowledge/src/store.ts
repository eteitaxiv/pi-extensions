/**
 * Core storage layer for the pi-knowledge extension.
 *
 * Zero runtime dependencies: node:fs/promises only. All path validation,
 * word-count enforcement, and tree/search/read/write/edit/move/delete
 * operations live here so they can be smoke-tested standalone.
 *
 * Invariants:
 *   - Every knowledge file is a markdown file under the knowledge root
 *     (default ~/.agents/knowledge), at most MAX_DEPTH levels deep.
 *   - Every write path is validated: relative paths only, no traversal,
 *     per-segment character whitelist, .md extension enforced.
 *   - WORD_LIMIT is a hard cap: write and edit refuse to persist any
 *     file whose word count exceeds it. WORD_WARN is a soft threshold
 *     surfaced in tool output so the agent can split before hitting it.
 */

import { mkdir, readFile, writeFile, readdir, rename, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import os from "node:os";

export const WORD_LIMIT = 1000;
export const WORD_WARN = 900;
export const MAX_DEPTH = 4;

export class KnowledgeError extends Error {}

export interface KnowledgeFile {
  /** Normalized knowledge-relative path, e.g. "self-hosting/hel.md" */
  rel: string;
  abs: string;
  words: number;
  /** First "# heading" line, or null */
  title: string | null;
}

export function defaultRoot(): string {
  return process.env.KNOWLEDGE_DIR || path.join(os.homedir(), ".agents", "knowledge");
}

export function countWords(text: string): number {
  const m = text.trim().match(/\S+/g);
  return m ? m.length : 0;
}

// ---------------------------------------------------------------- paths

function validateSegment(seg: string): void {
  if (!seg || seg === "." || seg === "..") {
    throw new KnowledgeError(`Invalid path segment: "${seg}".`);
  }
  if (!/^[\p{L}\p{N}._-]+$/u.test(seg)) {
    throw new KnowledgeError(
      `Invalid path segment: "${seg}". Use letters, digits, ".", "_" and "-" only.`,
    );
  }
  if (seg.endsWith(".")) {
    throw new KnowledgeError(`Invalid path segment: "${seg}".`);
  }
}

/**
 * Normalize a user-supplied path into a knowledge-relative file path.
 * Appends ".md" when missing, validates segments and depth, rejects
 * absolute paths and traversal.
 */
export function normalizeRel(raw: string): string {
  const trimmed = (raw || "").trim();
  if (trimmed.startsWith("/") || /^[a-zA-Z]:/.test(trimmed)) {
    throw new KnowledgeError("Absolute paths are not allowed. Use a knowledge-relative path like \"music/baroque.md\".");
  }
  let rel = trimmed.replace(/\\/g, "/").replace(/^\.\/+/, "");
  if (!rel) throw new KnowledgeError("Path is empty.");
  const segments = rel.split("/").filter((s) => s !== "");
  if (segments.length === 0) throw new KnowledgeError("Path is empty.");
  if (segments.length > MAX_DEPTH) {
    throw new KnowledgeError(`Path too deep: at most ${MAX_DEPTH} levels allowed.`);
  }
  for (const seg of segments) validateSegment(seg);
  const last = segments[segments.length - 1];
  if (!last.endsWith(".md")) segments[segments.length - 1] = `${last}.md`;
  return segments.join("/");
}

/** Normalize a directory-ish path (no .md appending), for category filters. */
export function normalizeDir(raw: string): string {
  let rel = (raw || "").trim().replace(/\\/g, "/").replace(/^\/+/, "").replace(/^\.\/+/, "").replace(/\/+$/, "");
  if (!rel) throw new KnowledgeError("Path is empty.");
  const segments = rel.split("/").filter((s) => s !== "");
  if (segments.length === 0) throw new KnowledgeError("Path is empty.");
  if (segments.length > MAX_DEPTH) {
    throw new KnowledgeError(`Path too deep: at most ${MAX_DEPTH} levels allowed.`);
  }
  for (const seg of segments) validateSegment(seg);
  return segments.join("/");
}

export function absFor(root: string, rel: string): string {
  return path.join(root, ...rel.split("/"));
}

// ---------------------------------------------------------------- walk

export async function listFiles(root: string, category?: string): Promise<KnowledgeFile[]> {
  const base = category ? absFor(root, normalizeDir(category)) : root;
  if (!existsSync(base)) {
    if (category) throw new KnowledgeError(`Category not found: ${category}`);
    return [];
  }
  const files: KnowledgeFile[] = [];
  const walk = async (dir: string) => {
    const entries = await readdir(dir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
      } else if (entry.isFile() && entry.name.endsWith(".md")) {
        const rel = path.relative(root, full).split(path.sep).join("/");
        const content = await readFile(full, "utf8");
        const title = extractTitle(content);
        files.push({ rel, abs: full, words: countWords(content), title });
      }
    }
  };
  await walk(base);
  files.sort((a, b) => a.rel.localeCompare(b.rel));
  return files;
}

function extractTitle(content: string): string | null {
  const m = content.match(/^#\s+(.+)$/m);
  return m ? m[1].trim() : null;
}

// ---------------------------------------------------------------- tree

export async function renderTree(
  root: string,
  category?: string,
  opts: { compact?: boolean } = {},
): Promise<string> {
  const files = await listFiles(root, category);
  if (files.length === 0) {
    return category
      ? `No knowledge files under "${category}".`
      : "Knowledge base is empty. Use knowledge_write to create the first file.";
  }
  // Build a nested structure from rel paths.
  interface Node {
    dirs: Map<string, Node>;
    files: KnowledgeFile[];
  }
  const rootNode: Node = { dirs: new Map(), files: [] };
  for (const f of files) {
    const parts = f.rel.split("/");
    let node = rootNode;
    for (const dir of parts.slice(0, -1)) {
      if (!node.dirs.has(dir)) node.dirs.set(dir, { dirs: new Map(), files: [] });
      node = node.dirs.get(dir)!;
    }
    node.files.push(f);
  }
  const lines: string[] = [category ? `${category}/` : "knowledge/"];
  const render = (node: Node, prefix: string) => {
    const dirs = [...node.dirs.entries()].sort((a, b) => a[0].localeCompare(b[0]));
    dirs.forEach(([name, child], i) => {
      const last = i === dirs.length - 1 && node.files.length === 0;
      lines.push(`${prefix}${last ? "└──" : "├──"} ${name}/`);
      render(child, `${prefix}${last ? "    " : "│   "}`);
    });
    node.files.forEach((f, i) => {
      const last = i === node.files.length - 1;
      const title = f.title ? ` — ${f.title}` : "";
      // Compact mode (system-prompt injection): path + title only. Word counts
      // are noise on every turn — surface them only near the cap, where a split
      // is actually due.
      const budget = opts.compact
        ? f.words >= 800
          ? ` · ${f.words}w (near ${WORD_LIMIT}-word cap)`
          : ""
        : ` · ${f.words} words (${Math.round((f.words / WORD_LIMIT) * 100)}%)`;
      lines.push(
        `${prefix}${last ? "└──" : "├──"} ${f.rel.split("/").pop()}${budget}${title}`,
      );
    });
  };
  render(rootNode, "");
  const totalWords = files.reduce((sum, f) => sum + f.words, 0);
  lines.push("");
  lines.push(
    opts.compact
      ? `${files.length} files · ${totalWords} words`
      : `${files.length} file${files.length === 1 ? "" : "s"} · ${totalWords} words total · limit ${WORD_LIMIT} words/file`,
  );
  return lines.join("\n");
}

// ---------------------------------------------------------------- search

export interface SearchHit {
  rel: string;
  line: number;
  text: string;
}

export async function searchFiles(
  root: string,
  query: string,
  opts: { category?: string; limit?: number } = {},
): Promise<{ hits: SearchHit[]; truncated: boolean; filesScanned: number }> {
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
  const needle = query.trim().toLowerCase();
  if (!needle) throw new KnowledgeError("Query is empty.");
  const files = await listFiles(root, opts.category);
  const hits: SearchHit[] = [];
  let truncated = false;
  for (const f of files) {
    const content = await readFile(f.abs, "utf8");
    const lines = content.split("\n");
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].toLowerCase().includes(needle)) {
        if (hits.length >= limit) {
          truncated = true;
          return { hits, truncated, filesScanned: files.length };
        }
        hits.push({ rel: f.rel, line: i + 1, text: lines[i].trim() });
      }
    }
  }
  return { hits, truncated, filesScanned: files.length };
}

// ---------------------------------------------------------------- read

export async function readKnowledge(root: string, rawRel: string): Promise<KnowledgeFile & { content: string }> {
  const rel = normalizeRel(rawRel);
  const abs = absFor(root, rel);
  if (!existsSync(abs)) {
    const suggestion = await closestSuggestion(root, rel);
    let hint = "";
    if (suggestion?.startsWith("no file")) hint = ` ${suggestion}.`;
    else if (suggestion) hint = ` Did you mean "${suggestion}"?`;
    throw new KnowledgeError(`Knowledge file not found: ${rel}.${hint}`);
  }
  const content = await readFile(abs, "utf8");
  return { rel, abs, content, words: countWords(content), title: extractTitle(content) };
}

async function closestSuggestion(root: string, rel: string): Promise<string | null> {
  const files = await listFiles(root).catch(() => [] as KnowledgeFile[]);
  if (files.length === 0) return null;
  const base = rel.replace(/\.md$/, "");
  const lastSeg = base.split("/").pop()!;
  const parent = base.includes("/") ? base.slice(0, base.lastIndexOf("/")) : null;
  // Same basename anywhere (score 3), same basename in same dir (4),
  // otherwise siblings in the same directory (1).
  let best: { rel: string; score: number } | null = null;
  const siblings: string[] = [];
  for (const f of files) {
    const fBase = f.rel.replace(/\.md$/, "");
    const fParent = fBase.includes("/") ? fBase.slice(0, fBase.lastIndexOf("/")) : null;
    const fLast = fBase.split("/").pop()!;
    let score = 0;
    if (f.rel === rel) score = 5;
    else if (fLast === lastSeg && fParent === parent) score = 4;
    else if (fLast === lastSeg) score = 3;
    else if (parent !== null && fParent === parent) {
      siblings.push(f.rel);
      continue;
    }
    if (score > 0 && (!best || score > best.score)) best = { rel: f.rel, score };
  }
  if (best) return best.rel;
  if (siblings.length > 0) {
    return `no file named "${lastSeg}.md" there, but the category has: ${siblings.slice(0, 5).join(", ")}`;
  }
  return null;
}

// ---------------------------------------------------------------- write

export interface WriteResult {
  rel: string;
  words: number;
  pct: number;
  warn: boolean;
  created: boolean;
}

export async function writeKnowledge(
  root: string,
  rawRel: string,
  content: string,
): Promise<WriteResult> {
  const rel = normalizeRel(rawRel);
  const words = countWords(content);
  if (words === 0) {
    throw new KnowledgeError("Refusing to write an empty file. Use knowledge_delete to remove it.");
  }
  if (words > WORD_LIMIT) {
    throw new KnowledgeError(
      `Refused: ${rel} would be ${words} words, over the ${WORD_LIMIT}-word hard limit ` +
        `(excess: ${words - WORD_LIMIT}). Condense the content, or split the topic into ` +
        `multiple files (e.g. ${rel.replace(/\.md$/, "")}/overview.md plus topic files).`,
    );
  }
  const abs = absFor(root, rel);
  const created = !existsSync(abs);
  await mkdir(path.dirname(abs), { recursive: true });
  const tmp = `${abs}.tmp-${process.pid}-${Date.now()}`;
  await writeFile(tmp, content, "utf8");
  await rename(tmp, abs);
  return { rel, words, pct: Math.round((words / WORD_LIMIT) * 100), warn: words >= WORD_WARN, created };
}

// ---------------------------------------------------------------- edit

export interface EditOp {
  oldText: string;
  newText: string;
}

export async function editKnowledge(
  root: string,
  rawRel: string,
  edits: EditOp[],
): Promise<{ rel: string; words: number; pct: number; warn: boolean; applied: number }> {
  if (!edits || edits.length === 0) throw new KnowledgeError("No edits provided.");
  const file = await readKnowledge(root, rawRel);
  let content = file.content;
  for (let i = 0; i < edits.length; i++) {
    const { oldText, newText } = edits[i];
    if (!oldText) throw new KnowledgeError(`Edit ${i + 1}: oldText is empty.`);
    const count = content.split(oldText).length - 1;
    if (count === 0) {
      throw new KnowledgeError(
        `Edit ${i + 1}: oldText not found in ${file.rel}. Nothing was applied.`,
      );
    }
    if (count > 1) {
      throw new KnowledgeError(
        `Edit ${i + 1}: oldText occurs ${count} times in ${file.rel}. Include more surrounding ` +
          `context to make it unique. Nothing was applied.`,
      );
    }
    content = content.replace(oldText, newText);
  }
  const words = countWords(content);
  if (words > WORD_LIMIT) {
    throw new KnowledgeError(
      `Refused: the edit would bring ${file.rel} to ${words} words, over the ` +
        `${WORD_LIMIT}-word hard limit. Trim other parts of the file or split the topic first. ` +
        `Nothing was applied.`,
    );
  }
  const tmp = `${file.abs}.tmp-${process.pid}-${Date.now()}`;
  await writeFile(tmp, content, "utf8");
  await rename(tmp, file.abs);
  return { rel: file.rel, words, pct: Math.round((words / WORD_LIMIT) * 100), warn: words >= WORD_WARN, applied: edits.length };
}

// ---------------------------------------------------------------- move

export async function moveKnowledge(
  root: string,
  rawFrom: string,
  rawTo: string,
): Promise<{ from: string; to: string; words: number }> {
  const from = normalizeRel(rawFrom);
  const to = normalizeRel(rawTo);
  const fromAbs = absFor(root, from);
  const toAbs = absFor(root, to);
  if (!existsSync(fromAbs)) {
    throw new KnowledgeError(`Knowledge file not found: ${from}.`);
  }
  if (existsSync(toAbs)) {
    throw new KnowledgeError(`Destination already exists: ${to}. Delete it first or pick another name.`);
  }
  const content = await readFile(fromAbs, "utf8");
  await mkdir(path.dirname(toAbs), { recursive: true });
  await rename(fromAbs, toAbs);
  return { from, to, words: countWords(content) };
}

// ---------------------------------------------------------------- delete

export async function deleteKnowledge(
  root: string,
  rawPath: string,
  confirm: boolean,
): Promise<{ deleted: string; files: number; wasDir: boolean }> {
  const root_ = root;
  // Try file interpretation first.
  const relFile = normalizeRel(rawPath);
  const fileAbs = absFor(root_, relFile);
  if (existsSync(fileAbs)) {
    await rm(fileAbs);
    await pruneEmptyDirs(root_, path.dirname(fileAbs));
    return { deleted: relFile, files: 1, wasDir: false };
  }
  // Then directory interpretation.
  const relDir = normalizeDir(rawPath);
  const dirAbs = absFor(root_, relDir);
  if (existsSync(dirAbs)) {
    if (!confirm) {
      throw new KnowledgeError(
        `"${relDir}" is a directory. Pass confirm=true to delete it and everything inside it.`,
      );
    }
    const files = await listFiles(root_, relDir);
    await rm(dirAbs, { recursive: true });
    await pruneEmptyDirs(root_, path.dirname(dirAbs));
    return { deleted: relDir, files: files.length, wasDir: true };
  }
  throw new KnowledgeError(`Not found: ${rawPath}`);
}

async function pruneEmptyDirs(root: string, dir: string): Promise<void> {
  let current = dir;
  while (current.startsWith(root + path.sep)) {
    const entries = await readdir(current);
    if (entries.length > 0) break;
    await rm(current, { recursive: true });
    current = path.dirname(current);
  }
}
