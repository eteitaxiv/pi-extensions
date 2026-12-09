/**
 * Pure parameter normalization and validation.
 *
 * Pi validates the TypeBox schema before execute(); this module covers the
 * semantic rules (uniqueness, reserved labels, runtime limits) and returns a
 * message that names the field and the fix, so the model can self-correct in
 * one step.
 */
import {
  MAX_HEADER_LENGTH,
  MAX_LABEL_LENGTH,
  MAX_OPTIONS,
  MAX_QUESTIONS,
  MIN_OPTIONS,
  type QuestionData,
  type QuestionParams,
  RESERVED_LABELS,
} from "./schema.ts";

export const ERROR_NO_QUESTIONS = "Error: questions is empty — provide 1-4 questions.";
export const ERROR_TOO_MANY_QUESTIONS = `Error: questions has more than ${MAX_QUESTIONS} entries — ask at most ${MAX_QUESTIONS} per call.`;
export const ERROR_DUPLICATE_QUESTION = "Error: two questions have identical text — make each question unique.";
export const ERROR_TOO_FEW_OPTIONS = `Error: a question has fewer than ${MIN_OPTIONS} options — provide ${MIN_OPTIONS}-${MAX_OPTIONS}.`;
export const ERROR_TOO_MANY_OPTIONS = `Error: a question has more than ${MAX_OPTIONS} options — provide ${MIN_OPTIONS}-${MAX_OPTIONS}.`;
export const ERROR_RESERVED_LABEL = `Error: an option label is reserved (${RESERVED_LABELS.join(", ")}) — the host appends those rows itself; choose another label.`;
export const ERROR_DUPLICATE_OPTION_LABEL =
  "Error: two options in one question share a label — make each option label unique.";
export const ERROR_HEADER_TOO_LONG = `Error: a question header exceeds ${MAX_HEADER_LENGTH} characters — shorten it.`;
export const ERROR_LABEL_TOO_LONG = `Error: an option label exceeds ${MAX_LABEL_LENGTH} characters — shorten it.`;

export type ValidationResult =
  | { ok: true; questions: QuestionData[] }
  | { ok: false; error: string; message: string };

/** Normalize CR/CRLF so terminal rendering and comparisons see the same text. */
export function normalizeLineTerminators(text: string): string {
  return text.replace(/\r\n/g, "\n").replace(/\r/g, "");
}

function normalizeStringFields<T extends object>(obj: T, keys: readonly (keyof T)[]): T {
  const out = { ...obj };
  for (const key of keys) {
    const value = obj[key];
    if (typeof value === "string") out[key] = normalizeLineTerminators(value) as T[typeof key];
  }
  return out;
}

export function normalizeQuestionParams(params: QuestionParams): QuestionParams {
  if (!params || !Array.isArray(params.questions)) return params;
  return {
    ...params,
    questions: params.questions.map((q) => {
      if (!q || typeof q !== "object") return q;
      const options = Array.isArray(q.options)
        ? q.options.map((o) => (o && typeof o === "object" ? normalizeStringFields(o, ["label", "description", "preview"]) : o))
        : q.options;
      return { ...normalizeStringFields(q, ["question", "header"]), options };
    }),
  };
}

const RESERVED_LABEL_SET: ReadonlySet<string> = new Set(RESERVED_LABELS);

export function validateQuestions(params: QuestionParams): ValidationResult {
  const questions = params?.questions;
  if (!Array.isArray(questions) || questions.length === 0) {
    return { ok: false, error: "no_questions", message: ERROR_NO_QUESTIONS };
  }
  if (questions.length > MAX_QUESTIONS) {
    return { ok: false, error: "too_many_questions", message: ERROR_TOO_MANY_QUESTIONS };
  }

  const seenQuestions = new Set<string>();
  for (const q of questions) {
    if (!q || typeof q !== "object") {
      return {
        ok: false,
        error: "invalid_question",
        message: "Error: questions contains a non-object entry — each question must be an object.",
      };
    }
    if (seenQuestions.has(q.question)) {
      return { ok: false, error: "duplicate_question", message: ERROR_DUPLICATE_QUESTION };
    }
    seenQuestions.add(q.question);
    if (typeof q.header === "string" && q.header.length > MAX_HEADER_LENGTH) {
      return { ok: false, error: "header_too_long", message: ERROR_HEADER_TOO_LONG };
    }
  }

  for (const q of questions) {
    if (!Array.isArray(q.options) || q.options.length < MIN_OPTIONS) {
      return { ok: false, error: "empty_options", message: ERROR_TOO_FEW_OPTIONS };
    }
    if (q.options.length > MAX_OPTIONS) {
      return { ok: false, error: "too_many_options", message: ERROR_TOO_MANY_OPTIONS };
    }
    const seenLabels = new Set<string>();
    for (const o of q.options) {
      if (!o || typeof o !== "object") {
        return {
          ok: false,
          error: "invalid_option",
          message: "Error: an option is not an object — each option needs a label and description.",
        };
      }
      if (typeof o.label === "string" && o.label.length > MAX_LABEL_LENGTH) {
        return { ok: false, error: "label_too_long", message: ERROR_LABEL_TOO_LONG };
      }
      if (RESERVED_LABEL_SET.has(o.label)) {
        return { ok: false, error: "reserved_label", message: ERROR_RESERVED_LABEL };
      }
      if (seenLabels.has(o.label)) {
        return { ok: false, error: "duplicate_option_label", message: ERROR_DUPLICATE_OPTION_LABEL };
      }
      seenLabels.add(o.label);
    }
  }

  return { ok: true, questions: questions as QuestionData[] };
}

/**
 * Pi's `prepareArguments` hook: undo double-encoded nested arguments before
 * schema validation. Only strings in array/object positions are decoded, and
 * only when they parse to the expected shape.
 */
export function prepareAskArguments(args: unknown): QuestionParams {
  if (!isRecord(args)) return args as QuestionParams;
  const questions = decodeArray(args.questions);
  if (!Array.isArray(questions)) return args as QuestionParams;
  const decoded = questions.map((q) => {
    const question = decodeObject(q);
    if (!isRecord(question)) return question;
    const options = decodeArray(question.options);
    return Array.isArray(options) ? { ...question, options: options.map(decodeObject) } : question;
  });
  return { ...args, questions: decoded } as unknown as QuestionParams;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function decodeArray(value: unknown): unknown {
  const parsed = typeof value === "string" ? parseJson(value) : value;
  return Array.isArray(parsed) ? parsed : value;
}

function decodeObject(value: unknown): unknown {
  const parsed = typeof value === "string" ? parseJson(value) : value;
  return isRecord(parsed) ? parsed : value;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}