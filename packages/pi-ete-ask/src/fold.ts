/**
 * Sequential dialog fallback for hosts without the Lounge envelope.
 *
 * RPC exposes only select/input/editor, so a questionnaire is walked one
 * native dialog at a time. Previews are folded into the select title (there
 * is no side-by-side pane); multi-select uses a small number-list grammar.
 * Dismissing a dialog cancels the questionnaire; any other reply is treated
 * as the user's own answer, never as a dismissal.
 */
import type { AskAnswer, QuestionData, QuestionParams } from "./schema.ts";

export interface DialogUI {
  select(title: string, options: string[]): Promise<string | undefined>;
  input(title: string, placeholder?: string): Promise<string | undefined>;
}

export interface FoldResult {
  answers: AskAnswer[];
  cancelled: boolean;
}

const CUSTOM_LABEL = "Type something.";
const MULTI_INSTRUCTIONS =
  'Enter the numbers of all that apply, comma-separated (e.g. "1,3"). Add "; custom answer" to include your own text, or type only custom text.';
const CUSTOM_ANSWER_TITLE = "Type your answer:";
const MULTI_PLACEHOLDER = "1,3; custom answer";

function formatOptionLine(option: QuestionData["options"][number], index: number): string {
  return `${index + 1}. ${option.label} — ${option.description}`;
}

function buildPreviewBlock(question: QuestionData): string {
  const blocks = question.options.flatMap((o, i) =>
    o.preview && o.preview.length > 0 ? [`--- ${i + 1}. ${o.label} preview ---\n${o.preview}`] : [],
  );
  return blocks.length > 0 ? `\n\n${blocks.join("\n\n")}` : "";
}

function parseIndex(token: string, count: number): number | null {
  const i = Number.parseInt(token, 10) - 1;
  return i >= 0 && i < count ? i : null;
}

function resolveReply(chosen: string, reply: string, lines: string[], q: QuestionData): number | undefined {
  const line = lines.indexOf(chosen);
  if (line >= 0) return line;
  if (/^\d+\.?$/.test(reply)) return parseIndex(reply, lines.length) ?? undefined;
  const label = q.options.findIndex((o) => o.label === reply);
  return label >= 0 ? label : undefined;
}

async function askSingleSelect(
  ui: DialogUI,
  q: QuestionData,
  questionIndex: number,
  header: string,
): Promise<AskAnswer | undefined> {
  const lines = q.options.map(formatOptionLine);
  lines.push(`${q.options.length + 1}. ${CUSTOM_LABEL}`);
  const title = `${header}${q.question}${buildPreviewBlock(q)}`;
  for (;;) {
    const chosen = await ui.select(title, lines);
    if (chosen == null) return undefined;
    const reply = chosen.trim();
    if (reply.length === 0) return undefined;
    const idx = resolveReply(chosen, reply, lines, q);
    if (idx === undefined) {
      return { questionIndex, question: q.question, kind: "custom", answer: reply };
    }
    if (idx < q.options.length) {
      const option = q.options[idx];
      return {
        questionIndex,
        question: q.question,
        kind: "option",
        answer: option.label,
        ...(option.preview && option.preview.length > 0 ? { preview: option.preview } : {}),
      };
    }
    const typed = await ui.input(
      `${header}${q.question}\n\n${q.options.map(formatOptionLine).join("\n")}\n\n${CUSTOM_ANSWER_TITLE}`,
      "",
    );
    if (typed == null || typed.trim().length === 0) continue;
    return { questionIndex, question: q.question, kind: "custom", answer: typed };
  }
}

async function askMultiSelect(
  ui: DialogUI,
  q: QuestionData,
  questionIndex: number,
  header: string,
): Promise<AskAnswer | undefined> {
  const list = q.options.map(formatOptionLine).join("\n");
  const value = await ui.input(`${header}${q.question}\n\n${list}\n\n${MULTI_INSTRUCTIONS}`, MULTI_PLACEHOLDER);
  if (value == null) return undefined;
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return { questionIndex, question: q.question, kind: "multi", answer: null, selected: [] };
  }
  const [selectionPart = "", ...customParts] = trimmed.split(";");
  const selection = selectionPart.trim();
  const custom = customParts.join(";").trim();
  const tokens = selection.split(/[,\s]+/).filter((token) => token.length > 0);
  const indices = tokens.map((token) => (/^\d+\.?$/.test(token) ? parseIndex(token, q.options.length) : null));
  if (selection.length === 0 || indices.every((i): i is number => i != null)) {
    const selected: string[] = [];
    for (const i of indices) {
      if (i == null) continue;
      const label = q.options[i].label;
      if (!selected.includes(label)) selected.push(label);
    }
    return {
      questionIndex,
      question: q.question,
      kind: "multi",
      answer: custom.length > 0 ? custom : null,
      selected,
    };
  }
  return { questionIndex, question: q.question, kind: "multi", answer: trimmed, selected: [] };
}

export async function runFold(ui: DialogUI, params: QuestionParams): Promise<FoldResult> {
  const answers: AskAnswer[] = [];
  for (let i = 0; i < params.questions.length; i++) {
    const q = params.questions[i];
    const header = q.header ? `[${q.header}] ` : "";
    const answer = q.multiSelect
      ? await askMultiSelect(ui, q, i, header)
      : await askSingleSelect(ui, q, i, header);
    if (answer === undefined) return { answers, cancelled: true };
    answers.push(answer);
  }
  return { answers, cancelled: false };
}