/**
 * pi-ete-ask — structured questions for Pi.
 *
 * `ask_user_question` keeps the established parameter shape. In Pi Lounge
 * (RPC + PI_LOUNGE=1) the whole questionnaire travels in one versioned
 * envelope so the host can render a single panel; everywhere else it falls
 * back to sequential native select/input dialogs. Headless runs return
 * immediately with `status: "unavailable"` instead of blocking.
 *
 * Every call appends a `pi-ete-ask` record to the session file, so answers
 * remain inspectable and replayable even when the call came through codemode.
 */
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

import { decodeAnswer, encodeEnvelope } from "./src/envelope.ts";
import { runFold } from "./src/fold.ts";
import { buildResult, buildValidationError } from "./src/result.ts";
import {
  type AskAnswer,
  type AskStatus,
  type QuestionData,
  type QuestionParams,
  QuestionParamsSchema,
} from "./src/schema.ts";
import { normalizeQuestionParams, prepareAskArguments, validateQuestions } from "./src/validate.ts";

export const ASK_ENTRY_TYPE = "pi-ete-ask";
export const ASK_TOOL_NAME = "ask_user_question";

export { decodeAnswer, decodeEnvelope, encodeAnswer, encodeEnvelope, isEnvelopeTitle } from "./src/envelope.ts";
export { runFold } from "./src/fold.ts";
export {
  buildAnsweredText,
  buildResult,
  buildValidationError,
  DECLINE_MESSAGE,
  formatAnswerScalar,
  UNAVAILABLE_MESSAGE,
} from "./src/result.ts";
export {
  MAX_HEADER_LENGTH,
  MAX_LABEL_LENGTH,
  MAX_OPTIONS,
  MAX_QUESTIONS,
  MIN_OPTIONS,
  QuestionParamsSchema,
  RESERVED_LABELS,
} from "./src/schema.ts";
export type { AskAnswer, AskDetails, AskStatus, QuestionData, QuestionParams } from "./src/schema.ts";
export {
  normalizeLineTerminators,
  normalizeQuestionParams,
  prepareAskArguments,
  validateQuestions,
} from "./src/validate.ts";

const DESCRIPTION = `Ask the user 1-4 structured questions when proceeding without the answer would be a guess. Each question needs 2-4 options with a concise label and a description; set multiSelect when choices are not mutually exclusive. The host appends a "Type something." row for custom answers — never author "Other" or "Type something." labels. If you recommend an option, put it first and append "(Recommended)" to its label.

Use option previews for concrete artifacts the user must compare (ASCII mockups, code snippets, diagrams, configs). Preview content is markdown in a monospace block; when any option has one, hosts may show a side-by-side layout. Do not use previews for simple preference questions, and only on single-select questions.`;

const PROMPT_SNIPPET = "Ask the user up to 4 structured questions when a decision is needed";

const PROMPT_GUIDELINES = [
  "Use ask_user_question only when proceeding without the answer would be a guess; never for a question the final message can simply ask.",
];

interface AskOutcome {
  status: AskStatus;
  answers: AskAnswer[];
}

/** Envelope path: one select for the whole questionnaire. */
async function runEnvelope(ctx: ExtensionContext, questions: QuestionData[]): Promise<AskOutcome> {
  const reply = await ctx.ui.select(encodeEnvelope({ questions }), ["answered", "declined"]);
  if (reply == null) return { status: "declined", answers: [] };
  if (reply.trim() === "declined") return { status: "declined", answers: [] };

  const decoded = decodeAnswer(reply);
  if (decoded) {
    return decoded.answers.length > 0
      ? { status: "answered", answers: decoded.answers }
      : { status: "declined", answers: [] };
  }

  // A host that does not understand the envelope may return arbitrary text
  // (or the "answered" placeholder). Treat it as the user's own answer to
  // the first question — never as a dismissal.
  const first = questions[0];
  return {
    status: "answered",
    answers: [{ questionIndex: 0, question: first.question, kind: "custom", answer: reply }],
  };
}

/** Fold path: sequential native dialogs for TUI and non-Lounge RPC hosts. */
async function runFoldPath(ctx: ExtensionContext, questions: QuestionData[]): Promise<AskOutcome> {
  const result = await runFold(ctx.ui, { questions });
  if (result.cancelled) return { status: "declined", answers: result.answers };
  return { status: "answered", answers: result.answers };
}

export default function askExtension(pi: ExtensionAPI): void {
  pi.registerCommand("ask-status", {
    description: "Show which ask_user_question channel this host uses",
    handler: async (_args, ctx) => {
      const channel =
        ctx.mode === "rpc" && process.env.PI_LOUNGE === "1"
          ? "envelope (Pi Lounge panel)"
          : ctx.hasUI
            ? "fold (sequential dialogs)"
            : "unavailable (headless)";
      const text = `ask_user_question: ${channel}`;
      if (ctx.hasUI) ctx.ui.notify(text, "info");
      else console.log(text);
    },
  });

  pi.registerTool({
    name: ASK_TOOL_NAME,
    label: "Ask User Question",
    // Direct exposure keeps the tool callable from codemode scripts as well
    // as declared to the model.
    exposure: "direct",
    description: DESCRIPTION,
    promptSnippet: PROMPT_SNIPPET,
    promptGuidelines: PROMPT_GUIDELINES,
    parameters: QuestionParamsSchema,
    prepareArguments: prepareAskArguments,

    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const normalized = normalizeQuestionParams(params as QuestionParams);
      const validation = validateQuestions(normalized);
      if (!validation.ok) {
        pi.appendEntry(ASK_ENTRY_TYPE, {
          questions: normalized?.questions ?? [],
          answers: [],
          status: "declined",
          error: validation.error,
        });
        return buildValidationError(validation.message, validation.error);
      }

      const questions = validation.questions;
      if (!ctx.hasUI) {
        pi.appendEntry(ASK_ENTRY_TYPE, { questions, answers: [], status: "unavailable" });
        return buildResult("unavailable", []);
      }

      const useEnvelope = ctx.mode === "rpc" && process.env.PI_LOUNGE === "1";
      const outcome = useEnvelope ? await runEnvelope(ctx, questions) : await runFoldPath(ctx, questions);

      pi.appendEntry(ASK_ENTRY_TYPE, { questions, answers: outcome.answers, status: outcome.status });
      return buildResult(outcome.status, outcome.answers);
    },
  });
}