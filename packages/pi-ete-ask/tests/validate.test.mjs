import test from "node:test";
import assert from "node:assert/strict";

import {
  normalizeLineTerminators,
  normalizeQuestionParams,
  prepareAskArguments,
  validateQuestions,
} from "../src/validate.ts";

const question = (overrides = {}) => ({
  header: "Library",
  question: "Which library?",
  options: [
    { label: "date-fns", description: "Small and focused" },
    { label: "Luxon", description: "Batteries included" },
  ],
  ...overrides,
});

const params = (questions) => ({ questions });

test("valid params pass and return the questions", () => {
  const result = validateQuestions(params([question()]));
  assert.equal(result.ok, true);
  assert.equal(result.questions.length, 1);
});

test("empty and oversized question lists are rejected with a fix", () => {
  const empty = validateQuestions(params([]));
  assert.equal(empty.ok, false);
  assert.match(empty.message, /1-4 questions/);

  const many = validateQuestions(params(Array.from({ length: 5 }, (_, i) => question({ question: `Q${i}?` }))));
  assert.equal(many.ok, false);
  assert.match(many.message, /at most 4/);
});

test("duplicate question text is rejected", () => {
  const result = validateQuestions(params([question(), question()]));
  assert.equal(result.ok, false);
  assert.equal(result.error, "duplicate_question");
});

test("option count bounds are enforced", () => {
  const few = validateQuestions(params([question({ options: [{ label: "only", description: "one" }] })]));
  assert.equal(few.ok, false);
  assert.match(few.message, /fewer than 2/);

  const many = validateQuestions(
    params([
      question({
        options: [
          { label: "a", description: "" },
          { label: "b", description: "" },
          { label: "c", description: "" },
          { label: "d", description: "" },
          { label: "e", description: "" },
        ],
      }),
    ]),
  );
  assert.equal(many.ok, false);
  assert.match(many.message, /more than 4/);
});

test("reserved labels are rejected before duplicate labels", () => {
  for (const label of ["Other", "Type something.", "Next"]) {
    const result = validateQuestions(
      params([question({ options: [{ label, description: "" }, { label: "ok", description: "" }] })]),
    );
    assert.equal(result.ok, false);
    assert.equal(result.error, "reserved_label");
  }

  const duplicate = validateQuestions(
    params([question({ options: [{ label: "same", description: "" }, { label: "same", description: "" }] })]),
  );
  assert.equal(duplicate.ok, false);
  assert.equal(duplicate.error, "duplicate_option_label");
});

test("header and label length limits are enforced at runtime", () => {
  const header = validateQuestions(params([question({ header: "x".repeat(17) })]));
  assert.equal(header.ok, false);
  assert.equal(header.error, "header_too_long");

  const label = validateQuestions(
    params([question({ options: [{ label: "x".repeat(61), description: "" }, { label: "ok", description: "" }] })]),
  );
  assert.equal(label.ok, false);
  assert.equal(label.error, "label_too_long");
});

test("line terminators are normalized before validation", () => {
  assert.equal(normalizeLineTerminators("a\r\nb\rc"), "a\nbc");
  const normalized = normalizeQuestionParams(
    params([
      question({
        header: "He\rader",
        options: [
          { label: "A\r", description: "d\r\n" },
          { label: "B", description: "" },
        ],
      }),
    ]),
  );
  assert.equal(normalized.questions[0].header, "Header");
  assert.equal(normalized.questions[0].options[0].label, "A");
  assert.equal(normalized.questions[0].options[0].description, "d\n");
});

test("prepareAskArguments decodes double-encoded questions and options", () => {
  const original = params([question()]);
  const encoded = {
    questions: JSON.stringify(
      original.questions.map((q) => ({ ...q, options: JSON.stringify(q.options) })),
    ),
  };
  const decoded = prepareAskArguments(encoded);
  assert.deepEqual(decoded, original);
  assert.deepEqual(prepareAskArguments(original), original);
});