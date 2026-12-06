/**
 * /specialists overlay — browse installed specialists and read their prompts.
 *
 * Two views: a selectable agent list, and a scrollable prompt reader.
 * Rendered via ctx.ui.custom() as a centered overlay; keyboard driven
 * (arrows/j/k, enter, pgup/pgdn, g/G, esc, q). No external dependencies:
 * plain-text layout first, ANSI styling applied to whole lines only.
 */
import type { AgentDef } from "./agents.ts";

const OVERLAY_WIDTH = 80;
const NAME_COL = 10;
const LIST_ROWS = 10;
const PROMPT_ROWS = 18;
const ELLIPSIS = "…";

const KEY = {
  up: "\x1b[A",
  down: "\x1b[B",
  pgup: "\x1b[5~",
  pgdown: "\x1b[6~",
  escape: "\x1b",
  enter: "\r",
  backspace: "\x7f",
};

const sgr = (code: string, text: string): string => (code ? `\u001B[${code}m${text}\u001B[0m` : text);
const bold = (text: string): string => sgr("1", text);
const dim = (text: string): string => sgr("2", text);
const cyan = (text: string): string => sgr("36", text);

function truncatePlain(text: string, maxWidth: number): string {
  if (text.length <= maxWidth) return text;
  if (maxWidth <= ELLIPSIS.length) return text.slice(0, maxWidth);
  return `${text.slice(0, maxWidth - ELLIPSIS.length)}${ELLIPSIS}`;
}

function wrapPlain(text: string, width: number): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split("\n")) {
    if (!paragraph.trim()) {
      lines.push("");
      continue;
    }
    let current = "";
    for (let word of paragraph.split(/\s+/)) {
      while (word.length > width) {
        if (current) {
          lines.push(current);
          current = "";
        }
        lines.push(word.slice(0, width));
        word = word.slice(width);
      }
      if (!current) current = word;
      else if (current.length + 1 + word.length <= width) current += ` ${word}`;
      else {
        lines.push(current);
        current = word;
      }
    }
    if (current) lines.push(current);
  }
  return lines;
}

const formatKb = (bytes: number): string => `${(bytes / 1024).toFixed(1)} KB`;

export class SpecialistsOverlay {
  private mode: "list" | "prompt" = "list";
  private selected = 0;
  private scroll = 0;
  private wrappedPrompt: string[] = [];
  private readonly agents: AgentDef[];
  private readonly done: (result: null) => void;

  constructor(agents: AgentDef[], done: (result: null) => void, initialName?: string) {
    this.agents = agents;
    this.done = done;
    if (initialName) {
      const index = agents.findIndex((agent) => agent.name.toLowerCase() === initialName.toLowerCase());
      if (index >= 0) {
        this.selected = index;
        this.openPrompt();
      }
    }
  }

  private get agent(): AgentDef {
    return this.agents[this.selected];
  }

  private openPrompt(): void {
    this.mode = "prompt";
    this.scroll = 0;
    this.wrappedPrompt = wrapPlain(this.agent.systemPrompt, OVERLAY_WIDTH - 4);
  }

  private move(delta: number): void {
    if (this.mode === "list") {
      this.selected = Math.min(this.agents.length - 1, Math.max(0, this.selected + delta));
    } else {
      this.scroll = Math.min(
        Math.max(0, this.wrappedPrompt.length - PROMPT_ROWS),
        Math.max(0, this.scroll + delta),
      );
    }
  }

  handleInput(data: string): void {
    if (data === KEY.escape || data === "q") {
      if (this.mode === "prompt") {
        this.mode = "list";
      } else {
        this.done(null);
      }
      return;
    }
    if (data === KEY.backspace) {
      this.mode = "list";
      return;
    }
    if (data === KEY.enter || data === "\n") {
      if (this.mode === "list") this.openPrompt();
      return;
    }
    if (data === KEY.up || data === "k") this.move(-1);
    else if (data === KEY.down || data === "j") this.move(1);
    else if (data === KEY.pgup) this.move(this.mode === "list" ? -LIST_ROWS : -PROMPT_ROWS);
    else if (data === KEY.pgdown) this.move(this.mode === "list" ? LIST_ROWS : PROMPT_ROWS);
    else if (data === "g") {
      if (this.mode === "list") this.selected = 0;
      else this.scroll = 0;
    } else if (data === "G") {
      if (this.mode === "list") this.selected = this.agents.length - 1;
      else this.scroll = Math.max(0, this.wrappedPrompt.length - PROMPT_ROWS);
    }
  }

  private header(): string {
    const title = this.mode === "list"
      ? ` Specialists — ${this.agents.length} installed`
      : ` ❮ ${this.agent.name} ❯`;
    return bold(cyan(truncatePlain(title, OVERLAY_WIDTH)));
  }

  private metaLines(): string[] {
    const agent = this.agent;
    const parts = [
      `tools: ${agent.tools?.join(", ") ?? "(inherits parent)"}`,
      agent.model ? `model: ${agent.model}` : "model: inherits session",
      agent.thinking ? `thinking: ${agent.thinking}` : undefined,
      `cap: ${Math.round(agent.outputMaxBytes / 1000)} KB`,
      `${formatKb(Buffer.byteLength(agent.systemPrompt, "utf8"))} prompt`,
    ].filter((part): part is string => part !== undefined);
    return [
      dim(truncatePlain(parts.join(" · "), OVERLAY_WIDTH)),
      dim(truncatePlain(`source: ${agent.sourcePath}`, OVERLAY_WIDTH)),
    ];
  }

  private footer(): string {
    const hint = this.mode === "list"
      ? " ↑/↓ or j/k select · enter view prompt · q/esc quit"
      : " ↑/↓ j/k scroll · pgup/pgdn page · g/G ends · esc/backspace/q back";
    const position = this.mode === "prompt" && this.wrappedPrompt.length > PROMPT_ROWS
      ? ` ${Math.min(this.scroll + PROMPT_ROWS, this.wrappedPrompt.length)}/${this.wrappedPrompt.length}`
      : "";
    return dim(truncatePlain(hint + position, OVERLAY_WIDTH));
  }

  private listRows(): string[] {
    const rows: string[] = [];
    const first = Math.min(
      Math.max(0, this.selected - Math.floor(LIST_ROWS / 2)),
      Math.max(0, this.agents.length - LIST_ROWS),
    );
    for (let index = first; index < Math.min(this.agents.length, first + LIST_ROWS); index++) {
      const agent = this.agents[index];
      const marker = index === this.selected ? "❯ " : "  ";
      const name = truncatePlain(agent.name, NAME_COL).padEnd(NAME_COL);
      const description = truncatePlain(agent.description, OVERLAY_WIDTH - NAME_COL - 6);
      const line = `${marker}${name}${description}`;
      rows.push(index === this.selected ? sgr("7", truncatePlain(line, OVERLAY_WIDTH)) : dim(truncatePlain(line, OVERLAY_WIDTH)));
    }
    while (rows.length < Math.min(LIST_ROWS, this.agents.length)) rows.push("");
    return rows;
  }

  private promptRows(): string[] {
    const rows: string[] = [];
    for (let index = this.scroll; index < Math.min(this.wrappedPrompt.length, this.scroll + PROMPT_ROWS); index++) {
      rows.push(`  ${truncatePlain(this.wrappedPrompt[index], OVERLAY_WIDTH - 2)}`);
    }
    while (rows.length < PROMPT_ROWS) rows.push("");
    return rows;
  }

  render(_width: number): string[] {
    const separator = dim("─".repeat(OVERLAY_WIDTH));
    const body = this.mode === "list" ? this.listRows() : this.promptRows();
    return [
      this.header(),
      ...(this.mode === "prompt" ? this.metaLines() : [dim(truncatePlain(
        ` /specialist <name> <task> runs one · install-example / delete manage definitions`,
        OVERLAY_WIDTH,
      ))]),
      separator,
      ...body,
      separator,
      this.footer(),
    ];
  }
}

export async function showSpecialists(
  agents: AgentDef[],
  ctx: { ui: { custom: <T>(factory: any, options?: any) => Promise<T>; notify: (message: string, type?: "info" | "warning" | "error") => void } },
  initialName?: string,
): Promise<void> {
  await ctx.ui.custom<null>(
    (tui: { requestRender: () => void }, _theme, _keybindings, done: (result: null) => void) => {
      const overlay = new SpecialistsOverlay(agents, done, initialName);
      return {
        render: (width: number) => overlay.render(width),
        invalidate: () => {},
        handleInput: (data: string) => {
          overlay.handleInput(data);
          tui.requestRender();
        },
      };
    },
    { overlay: true, overlayOptions: { anchor: "center", width: OVERLAY_WIDTH } },
  );
}
