// Opt-in live smoke test. Requires Kitesurf on its configured local endpoint.
// Delphi checks run only when DELPHI_ASK_URL is explicitly configured.
import ext from "../index.ts";

const tools = new Map();
const handlers = new Map();
await ext({ on: (event, handler) => handlers.set(event, handler), registerTool: (tool) => tools.set(tool.name, tool), registerCommand: () => {} });
let failures = 0;
const check = (name, condition, extra = "") => {
  console.log(`${condition ? "PASS" : "FAIL"} | ${name}${extra ? ` | ${extra}` : ""}`);
  if (!condition) failures++;
};

const browse = await tools.get("kitesurf_browse").execute("t1", { url: "https://example.com" }, undefined, undefined, {});
check("browse example.com", !browse.isError, browse.isError ? browse.content[0].text.slice(0, 200) : "");
check("browse output has title", browse.content[0].text.includes("Example Domain"));

const evaluation = await tools.get("kitesurf_eval").execute("t2", { expression: "document.querySelector('p')?.innerText" }, undefined, undefined, {});
check("eval reuses page", !evaluation.isError && evaluation.content[0].text.includes("documentation examples"), evaluation.content[0].text.slice(0, 200));

const navigated = await tools.get("kitesurf_eval").execute("t3", {
  url: "https://www.wikipedia.org/",
  expression: "JSON.stringify({ title: document.title, nodes: document.getElementsByTagName('*').length })",
}, undefined, undefined, {});
check("eval navigates", !navigated.isError && navigated.content[0].text.includes("Wikipedia"), navigated.content[0].text.slice(0, 200));

const bad = await tools.get("kitesurf_eval").execute("t4", { expression: "throw new Error('boom')" }, undefined, undefined, {});
check("bad JS returns isError", bad.isError && bad.content[0].text.includes("page JS error"));

if (process.env.DELPHI_ASK_URL) {
  const answer = await tools.get("delphi_ask").execute("t5", { question: "What is the boiling point of water at sea level? One sentence." }, undefined, undefined, {});
  check("Delphi answers", !answer.isError && answer.content[0].text.includes("100"), answer.content[0].text.slice(0, 200));
  check("Delphi lists sources", answer.content[0].text.includes("Sources:"));
  const threadId = /threadId: "([^"]+)"/.exec(answer.content[0].text)?.[1];
  check("Delphi returns threadId", Boolean(threadId));
  if (threadId) {
    const followup = await tools.get("delphi_ask").execute("t6", { question: "And at the top of Mount Everest?", threadId }, undefined, undefined, {});
    check("Delphi follow-up answers", !followup.isError && /70|71|72|boil/i.test(followup.content[0].text), followup.content[0].text.slice(0, 200));
  }
} else {
  console.log("SKIP | Delphi live checks (DELPHI_ASK_URL is not set)");
}

await handlers.get("session_shutdown")?.();
console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
