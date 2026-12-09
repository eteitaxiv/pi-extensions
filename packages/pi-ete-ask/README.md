# pi-ete-ask

Structured questions for [Pi](https://github.com/earendil-works/pi-coding-agent): the
`ask_user_question` tool, with a native one-panel questionnaire in Pi Lounge and a sequential
dialog fallback everywhere else. It replaces the third-party `rpiv-ask-user-question` with the
same tool name and parameter shape.

## Tool

```
ask_user_question({
  questions: [1..4 × {
    header: string,        // chip, max 16 characters
    question: string,      // the complete question
    options: [2..4 × {
      label: string,       // max 60 characters
      description: string,
      preview?: string,    // markdown, single-select only
    }],
    multiSelect?: boolean, // default false
  }]
})
```

The host appends a **Type something.** row for custom answers; authoring `Other`,
`Type something.`, or `Next` as an option label is rejected. Invalid calls return a message
that names the field and the fix.

Results are a compact JSON envelope in the text content, with the same object in
`details`:

```json
{
  "status": "answered | declined | unavailable",
  "answers": [
    {
      "questionIndex": 0,
      "question": "Which library?",
      "kind": "option | custom | multi",
      "answer": "date-fns",
      "selected": ["A", "C"],
      "preview": "…"
    }
  ]
}
```

## Channels

- **Pi Lounge** (`PI_LOUNGE=1`, RPC): one `select` call carries the whole questionnaire in a
  versioned envelope — `⟦pi-ete-ask:v1⟧` + JSON in the title, `⟦pi-ete-ask:answer:v1⟧` + JSON
  in the reply. Lounge renders every question in one panel with option rows, previews,
  checkboxes, custom-answer fields, and a single Submit/Decline.
- **Other RPC hosts and the terminal:** sequential native `select`/`input` dialogs. Previews
  are folded into the prompt; multi-select accepts `1,3; custom text`.
- **Headless** (`-p`, JSON mode, scheduled jobs, subagent children): no prompt; the tool
  returns `status: "unavailable"` immediately.

Every call appends a `pi-ete-ask` record (`{ questions, answers, status }`) to the session
file, including calls made through codemode.

## Status command

`/ask-status` reports which channel the current host uses: the Lounge envelope, the
sequential fold, or headless `unavailable`.

## Installation

```
pi install npm:pi-ete-ask
```

Requires the host to provide `@earendil-works/pi-coding-agent` and `typebox` (any Pi
installation does).

## License

MIT — see [LICENSE](LICENSE).