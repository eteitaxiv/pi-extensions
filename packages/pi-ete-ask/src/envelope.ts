/**
 * The versioned envelope that lets a host render one questionnaire panel.
 *
 * Request:  ⟦pi-ete-ask:v1⟧\n<JSON QuestionParams>   (select title)
 * Answer:   ⟦pi-ete-ask:answer:v1⟧\n<JSON { answers }> (select value)
 *
 * The envelope is transport, not UI: a host that does not understand it still
 * sees a select with the placeholder options ["answered", "declined"].
 */
import type { AskAnswer, QuestionParams } from "./schema.ts";

export const ASK_ENVELOPE_PREFIX = "⟦pi-ete-ask:v1⟧";
export const ASK_ANSWER_PREFIX = "⟦pi-ete-ask:answer:v1⟧";

export function isEnvelopeTitle(title: string): boolean {
  return title.startsWith(ASK_ENVELOPE_PREFIX);
}

export function encodeEnvelope(params: QuestionParams): string {
  return `${ASK_ENVELOPE_PREFIX}\n${JSON.stringify(params)}`;
}

export function decodeEnvelope(title: string): QuestionParams | null {
  if (!isEnvelopeTitle(title)) return null;
  const payload = title.slice(ASK_ENVELOPE_PREFIX.length).trim();
  const parsed = parseJson(payload);
  if (!isRecord(parsed) || !Array.isArray(parsed.questions)) return null;
  return parsed as unknown as QuestionParams;
}

export function encodeAnswer(answers: AskAnswer[]): string {
  return `${ASK_ANSWER_PREFIX}\n${JSON.stringify({ answers })}`;
}

export function isAnswerValue(value: string): boolean {
  return value.startsWith(ASK_ANSWER_PREFIX);
}

export function decodeAnswer(value: string): { answers: AskAnswer[] } | null {
  if (!isAnswerValue(value)) return null;
  const payload = value.slice(ASK_ANSWER_PREFIX.length).trim();
  const parsed = parseJson(payload);
  if (!isRecord(parsed) || !Array.isArray(parsed.answers)) return null;
  const answers: AskAnswer[] = [];
  for (const raw of parsed.answers) {
    if (!isRecord(raw)) return null;
    const { questionIndex, question, kind, answer, selected, preview } = raw;
    if (!Number.isSafeInteger(questionIndex) || typeof question !== "string") return null;
    if (kind !== "option" && kind !== "custom" && kind !== "multi") return null;
    if (answer !== null && typeof answer !== "string") return null;
    if (selected !== undefined && (!Array.isArray(selected) || !selected.every((s) => typeof s === "string"))) {
      return null;
    }
    if (preview !== undefined && typeof preview !== "string") return null;
    answers.push({
      questionIndex: questionIndex as number,
      question,
      kind,
      answer: answer as string | null,
      ...(selected !== undefined ? { selected: selected as string[] } : {}),
      ...(preview !== undefined ? { preview: preview as string } : {}),
    });
  }
  return { answers };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}