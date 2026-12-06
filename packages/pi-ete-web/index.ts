import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/**
 * pi-ete-web — rendered browsing through Kitesurf and cited research through
 * an explicitly configured Delphi deployment.
 *
 * The dependency-free CDP client uses Node's global WebSocket, keeps one
 * connection alive for the session, and reuses one page across browse/eval
 * calls. Kitesurf identifies itself honestly as Kitesurf/0.0.1 with
 * navigator.webdriver=true; this extension never disguises agent traffic or
 * attempts to solve bot challenges.
 */

const CDP_WS = process.env.KITESURF_WS ?? "ws://127.0.0.1:8787/devtools/browser";
const HEALTH_URL = process.env.KITESURF_HEALTH ?? "http://127.0.0.1:8787/health";
const DELPHI_ASK_URL = process.env.DELPHI_ASK_URL?.trim();
const DELPHI_TIMEOUT_MS = 120_000;
const MAX_OUT = 20_000;
const NAV_TIMEOUT_MS = 32_000; // engine's own egress timeout is 25 s
const EVAL_TIMEOUT_MS = 30_000;
const CMD_TIMEOUT_MS = 20_000;

function ok(text: string) {
  return { content: [{ type: "text" as const, text }], details: {} };
}
function fail(text: string) {
  return { content: [{ type: "text" as const, text }], details: {}, isError: true };
}
function cap(text: string): string {
  if (text.length <= MAX_OUT) return text;
  return text.slice(0, MAX_OUT) + `\n[output truncated at ${MAX_OUT} chars]`;
}
function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

// --- minimal CDP client ------------------------------------------------------

class Cdp {
  ws: WebSocket;
  nextId = 0;
  pending = new Map<
    number,
    { resolve: (v: any) => void; reject: (e: Error) => void }
  >();
  waiters: {
    method: string;
    resolve: (v: any) => void;
    reject: (e: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }[] = [];
  dead = false;

  constructor(ws: WebSocket) {
    this.ws = ws;
    ws.onmessage = (ev: MessageEvent) => {
      const m = JSON.parse(String(ev.data));
      if (m.id !== undefined && this.pending.has(m.id)) {
        const p = this.pending.get(m.id)!;
        this.pending.delete(m.id);
        if (m.error) p.reject(new Error(`${m.error.message ?? "CDP error"}`));
        else p.resolve(m.result);
      } else if (m.method) {
        for (let i = this.waiters.length - 1; i >= 0; i--) {
          if (this.waiters[i].method === m.method) {
            const w = this.waiters[i];
            clearTimeout(w.timer);
            this.waiters.splice(i, 1);
            w.resolve(m.params);
            break;
          }
        }
      }
    };
    ws.onclose = () => this.killAll(new Error("CDP connection closed"));
    ws.onerror = () => this.killAll(new Error("CDP connection error"));
  }

  static async connect(url = CDP_WS): Promise<Cdp> {
    const ws = new WebSocket(url);
    await new Promise((res, rej) => {
      ws.onopen = () => res(undefined);
      ws.onerror = () => rej(new Error(`cannot connect to Kitesurf CDP at ${url}`));
    });
    return new Cdp(ws);
  }

  killAll(e: Error) {
    if (this.dead) return;
    this.dead = true;
    for (const p of this.pending.values()) p.reject(e);
    this.pending.clear();
    for (const w of this.waiters) {
      clearTimeout(w.timer);
      w.reject(e);
    }
    this.waiters = [];
  }

  send(
    method: string,
    params: any = {},
    sessionId?: string,
    timeoutMs: number = CMD_TIMEOUT_MS
  ): Promise<any> {
    if (this.dead) return Promise.reject(new Error("CDP connection closed"));
    return new Promise((resolve, reject) => {
      const id = ++this.nextId;
      const msg: any = { id, method, params };
      if (sessionId) msg.sessionId = sessionId;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${method} timed out after ${timeoutMs / 1000}s`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      this.ws.send(JSON.stringify(msg));
    });
  }

  waitForEvent(method: string, timeoutMs: number): Promise<any> {
    if (this.dead) return Promise.reject(new Error("CDP connection closed"));
    return new Promise((resolve, reject) => {
      const w = {
        method,
        resolve,
        reject,
        timer: setTimeout(() => {
          const i = this.waiters.indexOf(w as any);
          if (i >= 0) this.waiters.splice(i, 1);
          reject(new Error(`timeout waiting for ${method}`));
        }, timeoutMs),
      };
      this.waiters.push(w as any);
    });
  }

  close() {
    this.dead = true;
    try {
      this.ws.close();
    } catch {
      // already closed
    }
  }
}

// --- session page state ------------------------------------------------------

interface PageState {
  cdp: Cdp;
  sessionId: string;
  targetId: string;
  url: string;
}
interface BrowseInput { url: string; maxChars?: number; waitMs?: number }
interface EvalInput { expression: string; url?: string; awaitPromise?: boolean }
interface DelphiInput { question: string; threadId?: string }
let page: PageState | null = null;

async function ensurePage(): Promise<PageState> {
  // engine up?
  try {
    const health = await fetch(HEALTH_URL);
    if (!health.ok) throw new Error(`health check returned ${health.status}`);
  } catch {
    throw new Error(
      "Kitesurf is not reachable at " + HEALTH_URL + ". " +
      "Start it with: docker start Kitesurf (or: docker run -d --name Kitesurf " +
      "-p 127.0.0.1:8787:8787 --restart unless-stopped ghcr.io/cloudflare/kitesurf). " +
      "It binds to loopback only — never expose it publicly; workerd is not a hardened sandbox."
    );
  }
  if (page && !page.cdp.dead) return page;
  const cdp = await Cdp.connect();
  const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await cdp.send("Target.attachToTarget", {
    targetId,
    flatten: true,
  });
  await cdp.send("Page.enable", {}, sessionId);
  await cdp.send("Runtime.enable", {}, sessionId);
  page = { cdp, sessionId, targetId, url: "about:blank" };
  return page;
}

async function navigate(p: PageState, url: string, settleMs: number) {
  const loadP = p.cdp.waitForEvent("Page.loadEventFired", NAV_TIMEOUT_MS).catch(() => null);
  const t0 = Date.now();
  await p.cdp.send("Page.navigate", { url }, p.sessionId, NAV_TIMEOUT_MS);
  const fired = await loadP;
  const loadMs = Date.now() - t0;
  if (settleMs > 0) await sleep(settleMs);
  p.url = url;
  return { loadMs, loadEvent: fired !== null };
}

async function evalInPage(p: PageState, expression: string, awaitPromise = true) {
  const r = await p.cdp.send(
    "Runtime.evaluate",
    { expression, returnByValue: true, awaitPromise },
    p.sessionId,
    EVAL_TIMEOUT_MS
  );
  if (r.exceptionDetails) {
    const d = r.exceptionDetails.exception?.description ?? r.exceptionDetails.text;
    throw new Error(`page JS error: ${d}`);
  }
  return r.result?.value;
}

const INFO_EXPR =
  "JSON.stringify({ url: location.href, title: document.title, " +
  "nodes: document.getElementsByTagName('*').length, " +
  "textLen: document.body ? document.body.innerText.length : 0 })";

// --- extension ---------------------------------------------------------------

export default function (pi: ExtensionAPI) {
  pi.on("before_agent_start", async (event) => {
    try {
      event.systemPromptOptions.sections.web =
        "Web tools: use ordinary search and URL-fetch tools when available for simple reads. " +
        "Use kitesurf_browse and kitesurf_eval for JavaScript-rendered pages, interactive " +
        "exploration, structured extraction, or private-network sites reachable by the " +
        "Kitesurf host. Browse first, then evaluate on the same page. Kitesurf is an honest " +
        "agent browser: pages see UA Kitesurf/0.0.1 with navigator.webdriver=true. Never " +
        "disguise agent traffic, spoof a human browser, or attempt bot challenges; report " +
        "blocked pages as blocked. Use delphi_ask for researched, cited answers and pass " +
        "threadId for follow-ups. Delphi requires an explicit DELPHI_ASK_URL configuration." +
        (DELPHI_ASK_URL ? "" : " Delphi is currently NOT configured.");
    } catch {
      // never block an agent run
    }
  });

  pi.on("session_shutdown", async () => {
    if (page) {
      page.cdp.close();
      page = null;
    }
  });

  pi.registerCommand("web", {
    description: "Show Kitesurf endpoints and whether Delphi is configured",
    handler: async (_args, ctx) => {
      const message = [
        `Kitesurf health: ${HEALTH_URL}`,
        `Kitesurf CDP: ${CDP_WS}`,
        `Delphi: ${DELPHI_ASK_URL ? "configured" : "not configured (set DELPHI_ASK_URL)"}`,
      ].join("\n");
      if (ctx.hasUI) ctx.ui.notify(message, "info");
      else process.stdout.write(`${message}\n`);
    },
  });

  pi.registerTool({
    name: "kitesurf_browse",
    label: "Kitesurf: Browse",
    description:
      "Direct-browse a URL through Kitesurf (an honest agent browser engine; identifies " +
      "as Kitesurf/0.0.1): navigates, waits for load, returns the page's rendered text. " +
      "Use for pages that need real JS rendering, interactive sites, or tailnet-only " +
      "self-hosted pages. For plain web search or reading a known URL, prefer Exa MCP " +
      "(web_search_exa / web_fetch_exa) instead. The page stays open — follow up with " +
      "kitesurf_eval on the same page for targeted extraction.",
    parameters: {
      type: "object",
      properties: {
        url: { type: "string", description: "Absolute URL to navigate to." },
        maxChars: {
          type: "number",
          description: "Max characters of page text to return (default 12000, max 20000).",
          minimum: 500,
          maximum: 20000,
        },
        waitMs: {
          type: "number",
          description: "Extra settle time after load for late JS, in ms (default 1200).",
          minimum: 0,
          maximum: 10000,
        },
      },
      required: ["url"],
      additionalProperties: false,
    },
    async execute(_id, raw) {
      const params = raw as BrowseInput;
      try {
        const p = await ensurePage();
        const { loadMs, loadEvent } = await navigate(p, params.url, params.waitMs ?? 1200);
        const infoRaw = await evalInPage(p, INFO_EXPR);
        const info = infoRaw ? JSON.parse(infoRaw) : {};
        const maxChars = Math.min(params.maxChars ?? 12000, MAX_OUT);
        const text = (await evalInPage(p, "document.body ? document.body.innerText : ''")) ?? "";
        const shown = text.slice(0, maxChars);
        let header =
          `Kitesurf/0.0.1 browsed ${params.url}\n` +
          `Final URL: ${info.url} | Title: ${JSON.stringify(info.title ?? "")}\n` +
          `Load: ${loadMs}ms${loadEvent ? "" : " (load event never fired — Kitesurf egress timeout is 25 s; may be a partial render)"} ` +
          `| DOM nodes: ${info.nodes} | text: ${info.textLen} chars (showing ${Math.min(shown.length, maxChars)})`;
        if (info.textLen > maxChars)
          header += `\n[truncated — use kitesurf_eval on this same page for targeted extraction]`;
        return ok(cap(header + "\n=== page text ===\n" + shown));
      } catch (e) {
        if (page) {
          page.cdp.close();
          page = null;
        }
        return fail(`kitesurf_browse failed: ${String(e)}`);
      }
    },
  });

  pi.registerTool({
    name: "kitesurf_eval",
    label: "Kitesurf: Eval",
    description:
      "Run JavaScript in a Kitesurf page and return the value: targeted extraction " +
      "(document.querySelector(...).innerText, structured data, link lists), page " +
      "interaction (clicks, forms), or fetch() from the page. Runs on the page opened by " +
      "the last kitesurf_browse; pass url to navigate (back) to a page first. The expression " +
      "is evaluated with returnByValue; return a JSON-serializable value.",
    parameters: {
      type: "object",
      properties: {
        expression: {
          type: "string",
          description: "JavaScript to evaluate in the page. Return a JSON-serializable value.",
        },
        url: {
          type: "string",
          description: "Optional URL to navigate to first (default: stay on the current page).",
        },
        awaitPromise: {
          type: "boolean",
          description: "Await a returned Promise before returning (default true).",
        },
      },
      required: ["expression"],
      additionalProperties: false,
    },
    async execute(_id, raw) {
      const params = raw as EvalInput;
      try {
        const p = await ensurePage();
        if (params.url && params.url !== p.url) {
          await navigate(p, params.url, 800);
        } else if (p.url === "about:blank") {
          return fail("no page open yet — pass url or run kitesurf_browse first");
        }
        const value = await evalInPage(p, params.expression, params.awaitPromise ?? true);
        return ok(
          cap(
            `Evaluated on ${p.url}:\n` +
              (value === undefined ? "(undefined)" : JSON.stringify(value, null, 1))
          )
        );
      } catch (e) {
        if (page) {
          page.cdp.close();
          page = null;
        }
        return fail(`kitesurf_eval failed: ${String(e)}`);
      }
    },
  });

  pi.registerTool({
    name: "delphi_ask",
    label: "Delphi: Ask",
    description:
      "Ask the configured Delphi deployment (an Exa Answer API application) a " +
      "question and get a researched, cited answer as a single response: answer text with " +
      "[n] markers, numbered source list, and suggested follow-ups. Use for questions that " +
      "need web research with citations. For a follow-up in the same conversation, pass " +
      "threadId from a previous delphi_ask result (or the id from a /t/<id> thread URL) — the " +
      "prior Q&A is used as context. One question at a time server-wide (409 BUSY if the " +
      "UI is mid-answer); answers typically take 3–30 s.",
    parameters: {
      type: "object",
      properties: {
        question: {
          type: "string",
          description: "The question to ask (at most 2000 characters).",
        },
        threadId: {
          type: "string",
          description:
            "Optional thread id for a follow-up question — from a previous delphi_ask result " +
            "(threadId field) or from the thread URL returned by your Delphi deployment. " +
            "Omit for a new conversation.",
        },
      },
      required: ["question"],
      additionalProperties: false,
    },
    async execute(_id, raw) {
      const params = raw as DelphiInput;
      if (!DELPHI_ASK_URL) {
        return fail("Delphi is not configured. Set DELPHI_ASK_URL to your deployment's /api/ask endpoint, for example https://delphi.example.com/api/ask.");
      }
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), DELPHI_TIMEOUT_MS);
      try {
        const body: Record<string, string> = { question: params.question };
        if (params.threadId) body.threadId = params.threadId;
        const res = await fetch(DELPHI_ASK_URL, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
          signal: controller.signal,
        });
        const text = await res.text();
        if (!res.ok) {
          return fail(
            `delphi_ask HTTP ${res.status}: ${text.slice(0, 400)}` +
              (res.status === 409 ? " — retry once the in-flight answer finishes." : "")
          );
        }
        const r = JSON.parse(text);
        const lines: string[] = [
          `Delphi answered (model: exa, ${r.citations?.length ?? 0} sources):`,
          "",
          r.answer ?? "",
        ];
        if (Array.isArray(r.citations) && r.citations.length) {
          lines.push("", "Sources:");
          for (const c of r.citations)
            lines.push(`[${c.ordinal}] ${c.title ?? c.url} — ${c.url}`);
        }
        if (Array.isArray(r.followups) && r.followups.length)
          lines.push("", "Suggested follow-ups: " + r.followups.join(" | "));
        if (r.threadId) {
          lines.push("", `Thread: ${r.threadUrl ?? r.threadId} — follow up with delphi_ask { question, threadId: "${r.threadId}" }`);
        }
        return ok(cap(lines.join("\n")));
      } catch (e) {
        return fail(`delphi_ask failed: ${String(e)}`);
      } finally {
        clearTimeout(timer);
      }
    },
  });
}
