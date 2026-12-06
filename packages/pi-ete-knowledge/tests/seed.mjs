/**
 * Seed a synthetic example knowledge base through the public store layer.
 * Always set KNOWLEDGE_DIR; the example refuses to write into a real default base.
 */
import { writeKnowledge, renderTree, defaultRoot } from "../src/store.ts";

if (!process.env.KNOWLEDGE_DIR) {
  throw new Error("Set KNOWLEDGE_DIR to a disposable or intentionally chosen example directory before seeding.");
}
const root = defaultRoot();
const files = {
  "projects/example.md": `# Example Project

A synthetic knowledge entry demonstrating durable project facts rather than session history.

## Deployment

The example service runs behind a reverse proxy on an internal host. Store credentials in the service's secret manager, not in knowledge files.

## Operations

Check health before restarting. Keep episodic incidents in a memory system and record only the stable resolution here.
`,
  "reading/preferences.md": `# Reading Preferences

A synthetic profile used by the seed example.

- Favors literary science fiction and carefully annotated classics.
- Prefers recommendations with a short explanation of style and themes.
- Does not want every passing conversation recorded as a permanent preference.
`,
  "reference/markdown.md": `# Markdown Conventions

Use one level-one title, relative links, and concise sections. Split a topic before it reaches the file word cap instead of compressing useful guidance into unreadable density.
`,
};

for (const [rel, content] of Object.entries(files)) {
  const result = await writeKnowledge(root, rel, content);
  console.log(`${result.created ? "created" : "replaced"} ${result.rel} · ${result.words} words (${result.pct}%)${result.warn ? " · near limit" : ""}`);
}
console.log("\n" + (await renderTree(root)));
