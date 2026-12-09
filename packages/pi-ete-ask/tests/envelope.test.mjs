import test from "node:test";
import assert from "node:assert/strict";

import {
  ASK_ANSWER_PREFIX,
  ASK_ENVELOPE_PREFIX,
  decodeAnswer,
  decodeEnvelope,
  encodeAnswer,
  encodeEnvelope,
  isAnswerValue,
  isEnvelopeTitle,
} from "../src/envelope.ts";

const params = {
  questions: [
    {
      header: "Library",
      question: "Which library?",
      options: [
        { label: "date-fns", description: "Small", preview: "```ts\nimport { format } from 'date-fns';\n```" },
        { label: "Luxon", description: "Batteries" },
      ],
    },
  ],
};

test("envelope round-trips the validated params", () => {
  const title = encodeEnvelope(params);
  assert.ok(title.startsWith(`${ASK_ENVELOPE_PREFIX}\n`));
  assert.equal(isEnvelopeTitle(title), true);
  assert.deepEqual(decodeEnvelope(title), params);
});

test("non-envelope titles and malformed payloads return null", () => {
  assert.equal(isEnvelopeTitle("Pick one"), false);
  assert.equal(decodeEnvelope("Pick one"), null);
  assert.equal(decodeEnvelope(`${ASK_ENVELOPE_PREFIX}\n{not json`), null);
  assert.equal(decodeEnvelope(`${ASK_ENVELOPE_PREFIX}\n{"questions":"nope"}`), null);
});

test("answer envelope round-trips structured answers", () => {
  const answers = [
    { questionIndex: 0, question: "Which library?", kind: "option", answer: "date-fns", preview: "preview" },
    { questionIndex: 1, question: "Which features?", kind: "multi", answer: "custom", selected: ["A", "B"] },
    { questionIndex: 2, question: "Anything else?", kind: "custom", answer: "free text" },
  ];
  const value = encodeAnswer(answers);
  assert.ok(value.startsWith(`${ASK_ANSWER_PREFIX}\n`));
  assert.equal(isAnswerValue(value), true);
  assert.deepEqual(decodeAnswer(value), { answers });
});

test("answer decoder rejects malformed payloads", () => {
  assert.equal(decodeAnswer("plain text"), null);
  assert.equal(decodeAnswer(`${ASK_ANSWER_PREFIX}\n{}`), null);
  assert.equal(decodeAnswer(`${ASK_ANSWER_PREFIX}\n{"answers":[{"questionIndex":"x"}]}`), null);
  assert.equal(
    decodeAnswer(`${ASK_ANSWER_PREFIX}\n{"answers":[{"questionIndex":0,"question":"Q","kind":"bogus","answer":"x"}]}`),
    null,
  );
  assert.deepEqual(decodeAnswer(`${ASK_ANSWER_PREFIX}\n{"answers":[]}`), { answers: [] });
});