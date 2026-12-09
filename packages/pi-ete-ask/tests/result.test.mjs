import test from "node:test";
import assert from "node:assert/strict";

import {
  buildAnsweredText,
  buildResult,
  buildValidationError,
  DECLINE_MESSAGE,
  formatAnswerScalar,
  UNAVAILABLE_MESSAGE,
} from "../src/result.ts";

const option = { questionIndex: 0, question: "Which library?", kind: "option", answer: "date-fns" };
const custom = { questionIndex: 1, question: "Anything else?", kind: "custom", answer: "free text" };
const multi = {
  questionIndex: 2,
  question: "Which features?",
  kind: "multi",
  answer: "note",
  selected: ["A", "C"],
};

test("answered text keeps the established envelope", () => {
  assert.equal(
    buildAnsweredText([option, custom]),
    'User has answered your questions: "Which library?"="date-fns". "Anything else?"="free text". You can now continue with the user\'s answers in mind.',
  );
});

test("multi answers join selected labels and custom text", () => {
  assert.equal(formatAnswerScalar(multi), "A, C, note");
  assert.equal(formatAnswerScalar({ ...multi, answer: null, selected: [] }), "(no input)");
  assert.equal(formatAnswerScalar({ ...custom, answer: null }), "(no input)");
});

test("previews are echoed in the answered text", () => {
  const text = buildAnsweredText([{ ...option, preview: "```ts\ncode\n```" }]);
  assert.match(text, /selected preview: ```ts\ncode\n```/);
});

test("buildResult serializes the JSON envelope as text and details", () => {
  const answered = buildResult("answered", [option]);
  assert.deepEqual(JSON.parse(answered.content[0].text), { status: "answered", answers: [option] });
  assert.deepEqual(answered.details, { status: "answered", answers: [option] });

  const declined = buildResult("declined", []);
  assert.deepEqual(JSON.parse(declined.content[0].text), { status: "declined", answers: [] });
  assert.deepEqual(declined.details, { status: "declined", answers: [] });

  const unavailable = buildResult("unavailable", []);
  assert.equal(unavailable.content[0].text, UNAVAILABLE_MESSAGE);
  assert.deepEqual(unavailable.details, { status: "unavailable", answers: [] });
});

test("answered with no answers still serializes the envelope", () => {
  assert.deepEqual(JSON.parse(buildResult("answered", []).content[0].text), { status: "answered", answers: [] });
});

test("validation errors name the field and carry the code", () => {
  const result = buildValidationError("Error: questions is empty — provide 1-4 questions.", "no_questions");
  assert.match(result.content[0].text, /questions is empty/);
  assert.deepEqual(result.details, {
    status: "declined",
    answers: [],
    error: "no_questions",
  });
});