/**
 * Title generation: prompt construction, response parsing, and the one-shot
 * model request through the host's model registry.
 *
 * Prompt and parsing adapted from agegr/pi-web's lib/session-title.ts
 * (MIT, Copyright (c) 2026 agegr).
 */
import { randomUUID } from "node:crypto";
import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import {
  getSupportedThinkingLevels,
  type Api,
  type AssistantMessage,
  type Context,
  type Model,
} from "@earendil-works/pi-ai";

const TITLE_TIMEOUT_MS = 90_000;
const TITLE_MAX_TOKENS = 256;
export const MAX_TITLE_LENGTH = 80;

const TITLE_SYSTEM_PROMPT =
  "You name chat sessions from a transcript. Reply with the title only.";

const TITLE_PROMPT = `Create a concise title for this session based on the conversation above.

Requirements:
- Match the primary language used by the user.
- Describe the user's concrete goal or the outcome, not the act of chatting.
- Use 4-12 words for space-separated languages, or 8-24 characters for CJK text when practical.
- Do not call any tools.
- Return only the title as plain text, with no quotes, label, markdown, or explanation.`;

/** Narrow slice of the host model registry the generator needs (testable). */
export interface TitleModelRegistry {
  streamSimple(
    model: Model<Api>,
    context: Context,
    options?: Record<string, unknown>,
  ): { result(): Promise<AssistantMessage> };
}

export interface GeneratedTitle {
  title: string;
  usage?: {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
  };
}

/**
 * Naming is a short classification task, so thinking only adds latency and
 * tokens: use the cheapest level the model actually supports. Gemini rejects
 * "minimal" and its SDK emits that level when thinking is disabled, so it
 * skips to the next supported level instead. (pi-web)
 */
export function resolveTitleThinkingLevel(model: Model<Api>): ThinkingLevel {
  if (!model.reasoning) return "off";
  // getSupportedThinkingLevels lists levels in ascending cost order.
  const supported = getSupportedThinkingLevels(model);
  const rejectsMinimal = model.api === "google-generative-ai" || /gemini/i.test(model.id);
  const usable = rejectsMinimal
    ? supported.filter((level) => level !== "off" && level !== "minimal")
    : supported;
  return usable[0] ?? supported[0] ?? "off";
}

function stripWrappingQuotes(value: string): string {
  const pairs: Array<[string, string]> = [
    ['"', '"'],
    ["'", "'"],
    ["`", "`"],
    ["\u201c", "\u201d"],
    ["\u300c", "\u300d"],
    ["\u300e", "\u300f"],
  ];
  for (const [start, end] of pairs) {
    if (value.startsWith(start) && value.endsWith(end) && value.length > start.length + end.length) {
      return value.slice(start.length, -end.length).trim();
    }
  }
  return value;
}

/** Clean a raw model reply into a session title; throws when unusable. */
export function parseGeneratedTitle(raw: string): string {
  let value = raw.trim();
  // The word after an opening fence on its own line is the info string
  // (```markdown, ```plaintext), never the title; a one-line fence has none.
  const fenced = value.match(/^```(?:[^\s`]*[ \t]*\r?\n|json|text)?\s*([\s\S]*?)\s*```$/i);
  if (fenced) value = fenced[1].trim();

  if (value.startsWith("{")) {
    try {
      const parsed = JSON.parse(value) as { title?: unknown };
      if (typeof parsed.title === "string") value = parsed.title.trim();
    } catch {
      // Fall back to plain-text cleanup below.
    }
  }

  value = value.split(/\r?\n/, 1)[0] ?? "";
  value = value.replace(/^(?:session\s+title|title|başlık|标题)\s*[:：-]\s*/i, "");
  value = stripWrappingQuotes(value).replace(/\s+/g, " ").trim();
  value = value.replace(/[。.!]+$/u, "").trim();

  if (!/[\p{L}\p{N}]/u.test(value)) {
    throw new Error("The model did not return a usable session title");
  }

  const characters = Array.from(value);
  if (characters.length > MAX_TITLE_LENGTH) {
    value = characters.slice(0, MAX_TITLE_LENGTH).join("").trim();
  }
  return value;
}

function titleFromAssistant(message: AssistantMessage): GeneratedTitle {
  if (message.stopReason === "error") {
    throw new Error(message.errorMessage || "The title model request failed");
  }
  if (message.stopReason === "aborted") {
    throw new Error("Session title generation timed out");
  }
  const text = message.content
    .filter((block): block is { type: "text"; text: string } => block.type === "text")
    .map((block) => block.text)
    .join("\n")
    .trim();
  if (!text) throw new Error("The model did not return a session title");
  return {
    title: parseGeneratedTitle(text),
    ...(message.usage
      ? {
          usage: {
            input: message.usage.input,
            output: message.usage.output,
            cacheRead: message.usage.cacheRead,
            cacheWrite: message.usage.cacheWrite,
          },
        }
      : {}),
  };
}

/**
 * One-shot title request: short system prompt, one user turn, no tools, a
 * fresh session id, and cacheRetention "none" — the request is too small and
 * too unique to reuse the live session's prefix or write a cache nobody reads.
 */
export async function generateTitle(options: {
  registry: TitleModelRegistry;
  model: Model<Api>;
  transcript: string;
  timeoutMs?: number;
}): Promise<GeneratedTitle> {
  const { registry, model, transcript } = options;
  const thinkingLevel = resolveTitleThinkingLevel(model);
  const context: Context = {
    systemPrompt: TITLE_SYSTEM_PROMPT,
    messages: [
      {
        role: "user",
        content: [{ type: "text", text: `${transcript}\n\n${TITLE_PROMPT}` }],
        timestamp: Date.now(),
      },
    ],
  };
  const streamOptions: Record<string, unknown> = {
    maxTokens: TITLE_MAX_TOKENS,
    cacheRetention: "none",
    sessionId: randomUUID(),
    ...(thinkingLevel !== "off" ? { reasoning: thinkingLevel } : {}),
  };

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), options.timeoutMs ?? TITLE_TIMEOUT_MS);
  try {
    const stream = registry.streamSimple(model, context, {
      ...streamOptions,
      signal: controller.signal,
    });
    return titleFromAssistant(await stream.result());
  } catch (error) {
    if (controller.signal.aborted) {
      throw new Error("Session title generation timed out");
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}
