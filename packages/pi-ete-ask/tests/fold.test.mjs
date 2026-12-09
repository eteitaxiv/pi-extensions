import test from "node:test";
import assert from "node:assert/strict";

import { runFold } from "../src/fold.ts";

const single = {
  header: "Library",
  question: "Which library?",
  options: [
    { label: "date-fns", description: "Small", preview: "PREVIEW-A" },
    { label: "Luxon", description: "Batteries" },
  ],
};

const multi = {
  header: "Features",
  question: "Which features?",
  multiSelect: true,
  options: [
    { label: "A", description: "first" },
    { label: "B", description: "second" },
    { label: "C", description: "third" },
  ],
};

/** Fake dialog UI: each call shifts the next scripted reply. */
function fakeUi(replies) {
  const calls = [];
  return {
    calls,
    async select(title, options) {
      calls.push({ method: "select", title, options });
      return replies.length ? replies.shift() : undefined;
    },
    async input(title, placeholder) {
      calls.push({ method: "input", title, placeholder });
      return replies.length ? replies.shift() : undefined;
    },
  };
}

test("single-select returns the chosen option with its preview", async () => {
  const ui = fakeUi(["1. date-fns — Small"]);
  const result = await runFold(ui, { questions: [single] });
  assert.equal(result.cancelled, false);
  assert.deepEqual(result.answers, [
    { questionIndex: 0, question: "Which library?", kind: "option", answer: "date-fns", preview: "PREVIEW-A" },
  ]);
  assert.match(ui.calls[0].title, /\[Library\] Which library\?/);
  assert.match(ui.calls[0].title, /--- 1\. date-fns preview ---\nPREVIEW-A/);
  assert.deepEqual(ui.calls[0].options, ["1. date-fns — Small", "2. Luxon — Batteries", "3. Type something."]);
});

test("bare numbers and exact labels resolve to options", async () => {
  const byNumber = await runFold(fakeUi(["2"]), { questions: [single] });
  assert.equal(byNumber.answers[0].answer, "Luxon");
  const byLabel = await runFold(fakeUi(["Luxon"]), { questions: [single] });
  assert.equal(byLabel.answers[0].answer, "Luxon");
});

test("the Type something row opens a free-text follow-up", async () => {
  const ui = fakeUi(["3. Type something.", "my own answer"]);
  const result = await runFold(ui, { questions: [single] });
  assert.deepEqual(result.answers, [
    { questionIndex: 0, question: "Which library?", kind: "custom", answer: "my own answer" },
  ]);
  assert.equal(ui.calls[1].method, "input");
});

test("cancelling the custom follow-up returns to the options", async () => {
  const ui = fakeUi(["3. Type something.", undefined, "2. Luxon — Batteries"]);
  const result = await runFold(ui, { questions: [single] });
  assert.equal(result.answers[0].answer, "Luxon");
  assert.equal(ui.calls.length, 3);
});

test("arbitrary host text is a custom answer, never a dismissal", async () => {
  const result = await runFold(fakeUi(["I prefer something else entirely"]), { questions: [single] });
  assert.equal(result.cancelled, false);
  assert.deepEqual(result.answers, [
    {
      questionIndex: 0,
      question: "Which library?",
      kind: "custom",
      answer: "I prefer something else entirely",
    },
  ]);
});

test("dismissing a dialog cancels the questionnaire", async () => {
  const result = await runFold(fakeUi([undefined]), { questions: [single] });
  assert.deepEqual(result, { answers: [], cancelled: true });
});

test("multi-select parses numbers and optional custom text", async () => {
  const ui = fakeUi(["1,3; my note"]);
  const result = await runFold(ui, { questions: [multi] });
  assert.deepEqual(result.answers, [
    { questionIndex: 0, question: "Which features?", kind: "multi", answer: "my note", selected: ["A", "C"] },
  ]);
  assert.match(ui.calls[0].title, /Enter the numbers of all that apply/);
});

test("multi-select empty commit and unparseable text are preserved", async () => {
  const empty = await runFold(fakeUi([""]), { questions: [multi] });
  assert.deepEqual(empty.answers, [
    { questionIndex: 0, question: "Which features?", kind: "multi", answer: null, selected: [] },
  ]);

  const custom = await runFold(fakeUi(["just my own idea"]), { questions: [multi] });
  assert.deepEqual(custom.answers, [
    { questionIndex: 0, question: "Which features?", kind: "multi", answer: "just my own idea", selected: [] },
  ]);
});

test("multiple questions walk sequentially and keep indexes", async () => {
  const ui = fakeUi(["1. date-fns — Small", "2,3"]);
  const result = await runFold(ui, { questions: [single, multi] });
  assert.equal(result.cancelled, false);
  assert.deepEqual(
    result.answers.map((a) => [a.questionIndex, a.kind, a.answer]),
    [
      [0, "option", "date-fns"],
      [1, "multi", null],
    ],
  );
  assert.deepEqual(result.answers[1].selected, ["B", "C"]);
});
