/**
 * The model-facing result envelope.
 *
 * `content[0].text` is the JSON `{ status, answers }` envelope serialized as
 * text; `details` carries the same structured record for hosts and replay.
 * Headless calls use a plain explanation because there is no answer payload.
 *
 * The prose helpers below are kept as a small public formatting API for hosts
 * that prefer a human-readable rendering of the same answers.
 */
import type { AskAnswer, AskDetails, AskStatus } from "./schema.ts";

export const DECLINE_MESSAGE = "User declined to answer questions";
export const UNAVAILABLE_MESSAGE =
  "No interactive user is available in this run (headless/print mode), so ask_user_question cannot prompt. Proceed without an answer, or ask the question in your final message.";
export const ENVELOPE_PREFIX = "User has answered your questions:";
export const ENVELOPE_SUFFIX = "You can now continue with the user's answers in mind.";
export const NO_INPUT_PLACEHOLDER = "(no input)";

export function formatAnswerScalar(answer: AskAnswer): string {
  switch (answer.kind) {
    case "multi": {
      const values = [...(answer.selected ?? [])];
      if (answer.answer && answer.answer.length > 0) values.push(answer.answer);
      return values.length > 0 ? values.join(", ") : NO_INPUT_PLACEHOLDER;
    }
    case "custom":
      return answer.answer && answer.answer.length > 0 ? answer.answer : NO_INPUT_PLACEHOLDER;
    case "option":
      return answer.answer ?? NO_INPUT_PLACEHOLDER;
  }
}

function buildAnswerSegment(answer: AskAnswer): string {
  const parts = [`"${answer.question}"="${formatAnswerScalar(answer)}"`];
  if (answer.preview && answer.preview.length > 0) parts.push(`selected preview: ${answer.preview}`);
  return `${parts.join(". ")}.`;
}

export function buildAnsweredText(answers: AskAnswer[]): string {
  if (answers.length === 0) return DECLINE_MESSAGE;
  return `${ENVELOPE_PREFIX} ${answers.map(buildAnswerSegment).join(" ")} ${ENVELOPE_SUFFIX}`;
}

export function buildResult(
  status: AskStatus,
  answers: AskAnswer[],
  error?: string,
): { content: Array<{ type: "text"; text: string }>; details: AskDetails } {
  // The model-facing envelope is the same JSON object carried in `details`,
  // serialized as text. Headless calls use a plain explanation instead, since
  // there is no answer payload to serialize.
  const text = status === "unavailable" ? UNAVAILABLE_MESSAGE : JSON.stringify({ status, answers });
  return {
    content: [{ type: "text", text }],
    details: { status, answers, ...(error ? { error } : {}) },
  };
}

/** Invalid params: the text names the field and the fix; details carry the code. */
export function buildValidationError(message: string, error: string) {
  return {
    content: [{ type: "text" as const, text: message }],
    details: { status: "declined" as const, answers: [], error },
  };
}