# pi-ete-knowledge

A curated, hierarchical Markdown knowledge base for [Pi](https://pi.dev), managed by the agent through explicit tools. It is designed for durable preferences, project facts, procedures, and pointers—not for dumping entire conversations into permanent context.

## How it works

The live tree is injected into the system prompt as a compact `<knowledge_tree>` section containing paths, titles, and word budgets, but never file contents. The agent discovers structure first and reads only the files relevant to the task. Tree changes are diffed between runs, so the model does not need to call a listing tool merely to notice a new file.

Every file has a hard 1000-word cap enforced by the tool layer. Writes and edits that would exceed it are refused atomically; a soft warning begins at 900 words. Paths are knowledge-relative, absolute paths and traversal are rejected, `.md` is required, and depth is limited to four levels. Persistence uses temporary files and atomic renames.

Knowledge and episodic memory are complementary: stable, structured reference belongs here; events and conversational history belong in a memory system such as Mnemosyne. Knowledge files should point to episodic detail rather than duplicate it.

## Install

```bash
pi install npm:pi-ete-knowledge
```

Reload or restart long-lived Pi hosts after installation. Remove with `pi remove npm:pi-ete-knowledge`.

By default, knowledge lives in `~/.agents/knowledge`. Set `KNOWLEDGE_DIR` to use another root. The directory is created on the first write; no personal knowledge files are bundled with the package.

## Tools and command

| Tool | Purpose |
| --- | --- |
| `knowledge_list` | Show the tree, titles, and word budgets without file contents |
| `knowledge_read` | Read one selected Markdown file |
| `knowledge_search` | Case-insensitive substring search returning matching lines and paths |
| `knowledge_write` | Create or replace a file, enforcing the cap |
| `knowledge_edit` | Apply targeted replacements and re-enforce the cap atomically |
| `knowledge_move` | Move or rename a file without overwriting the destination |
| `knowledge_delete` | Delete a file, or a directory only with explicit confirmation |

`/knowledge` displays the current tree. Tool descriptions and the injected section teach the agent the intended tree-first, selective-read workflow.

## Example layout

```text
~/.agents/knowledge/
├── projects/
│   └── example.md
├── reading/
│   └── preferences.md
└── reference/
    └── markdown.md
```

Keep fewer, denser topical files rather than many thin files: the tree is prompt context paid on every turn. Do not store credentials, private keys, or sensitive personal records in this plaintext knowledge base.

## Tests and synthetic seed

```bash
npm test
KNOWLEDGE_DIR="$(mktemp -d)" npm run seed:example
```

The tests cover the store layer and system-prompt injection using temporary directories. The optional seed script refuses to run without an explicit `KNOWLEDGE_DIR` and writes only synthetic example content.

## License

MIT
