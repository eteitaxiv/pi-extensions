/**
 * Headless child execution: spawn, stream, abort.
 *
 * This is the only module besides index.ts that imports the Pi host at
 * runtime (for the shared truncation helpers), so it is exercised through Pi
 * rather than the unit tests. Behavior is intentionally unchanged from the
 * private extension.
 */
import { spawn, type ChildProcess } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { truncateHead, truncateTail } from "@earendil-works/pi-coding-agent";

import { type DispatchDefaults, type RunResult, buildChildArgs, emptyUsage, reduceJsonLine, type ChildState } from "./child.ts";
import type { AgentDef } from "./agents.ts";

export const ABORT_GRACE_MS = 3_000;
export const STDERR_MAX_BYTES = 8_000;
export const STDERR_MAX_LINES = 100;
/** Set on every spawned child; the extension registers nothing when it is "1". */
export const CHILD_ENV = "PI_SPECIALISTS_CHILD";
export const TRUNCATION_NOTICE = "[Output truncated]";

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** The child's system prompt is fully replaced, so Pi's date injection is
 * gone with it. Feed the real date in the first user message instead — the
 * system prompt stays byte-stable per agent, keeping prompt-cache prefixes
 * intact, while the date is recomputed at spawn time. */
function currentDateLine(): string {
  const now = new Date();
  const date = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  return `Current date: ${date} (${WEEKDAYS[now.getDay()]}). Use this for all recency judgments; do not guess.`;
}

export function truncateToolOutput(output: string, maxBytes: number): string {
  const limits = { maxLines: Number.MAX_SAFE_INTEGER, maxBytes };
  const truncated = truncateHead(output, limits);
  if (!truncated.truncated) return truncated.content;
  const visible = truncateHead(output, {
    maxLines: Number.MAX_SAFE_INTEGER,
    maxBytes: Math.max(1, maxBytes - Buffer.byteLength(TRUNCATION_NOTICE, "utf8") - 2),
  }).content;
  return `${visible}\n\n${TRUNCATION_NOTICE}`;
}

function resolvePiCliScript(): string | undefined {
  // npm installs `pi` as a shim that spawn cannot execute without a shell,
  // so locate the CLI script and run it with the current runtime instead.
  try {
    const entry = fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent"));
    const cli = path.join(path.dirname(path.dirname(entry)), "dist", "cli.js");
    return fs.existsSync(cli) ? cli : undefined;
  } catch {
    return undefined;
  }
}

export function getPiInvocation(args: string[]): { command: string; args: string[] } {
  const currentScript = process.argv[1];
  const isBunVirtualScript = currentScript?.startsWith("/$bunfs/root/");
  if (currentScript && !isBunVirtualScript && fs.existsSync(currentScript)) {
    return { command: process.execPath, args: [currentScript, ...args] };
  }
  const executable = path.basename(process.execPath).toLowerCase();
  if (!/^(node|bun)(\.exe)?$/.test(executable)) return { command: process.execPath, args };
  const cliScript = resolvePiCliScript();
  if (cliScript) return { command: process.execPath, args: [cliScript, ...args] };
  return { command: "pi", args };
}

export function killProcessTree(proc: ChildProcess, force: boolean): void {
  if (!proc.pid) return;
  if (process.platform === "win32") {
    const args = ["/pid", String(proc.pid), "/t"];
    if (force) args.push("/f");
    const killer = spawn("taskkill", args, { stdio: "ignore", windowsHide: true });
    killer.unref();
    return;
  }
  try {
    process.kill(-proc.pid, force ? "SIGKILL" : "SIGTERM");
  } catch {
    try { proc.kill(force ? "SIGKILL" : "SIGTERM"); } catch { /* already gone */ }
  }
}

export async function runChild(
  cwd: string,
  agent: AgentDef,
  defaults: DispatchDefaults,
  task: string,
  signal: AbortSignal | undefined,
  onOutput: ((state: ChildState) => void) | undefined,
): Promise<RunResult> {
  const state: ChildState = { output: "", usage: emptyUsage() };
  let stderr = "";
  let aborted = false;
  const args = buildChildArgs(agent, defaults);
  const invocation = getPiInvocation(args);
  const exitCode = await new Promise<number>((resolve, reject) => {
    const proc = spawn(invocation.command, invocation.args, {
      cwd,
      shell: false,
      detached: process.platform !== "win32",
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, [CHILD_ENV]: "1" },
    });
    let buffer = "";
    let closed = false;
    let forceTimer: ReturnType<typeof setTimeout> | undefined;
    const consume = (line: string): void => {
      if (!line.trim()) return;
      reduceJsonLine(state, line);
      onOutput?.(state);
    };
    const abort = (): void => {
      aborted = true;
      killProcessTree(proc, false);
      forceTimer = setTimeout(() => { if (!closed) killProcessTree(proc, true); }, ABORT_GRACE_MS);
    };
    proc.stdout.on("data", (chunk) => {
      buffer += chunk.toString();
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      try { for (const line of lines) consume(line); } catch (error) { reject(error); killProcessTree(proc, true); }
    });
    proc.stderr.on("data", (chunk) => {
      stderr = truncateTail(`${stderr}${chunk.toString()}`, {
        maxLines: STDERR_MAX_LINES,
        maxBytes: STDERR_MAX_BYTES,
      }).content;
    });
    proc.stdin?.on("error", (error) => {
      if (!closed) reject(new Error(`failed to write task to child: ${error.message}`));
    });
    proc.on("error", (error) => reject(new Error(`failed to start child: ${error.message}`)));
    proc.on("close", (code) => {
      closed = true;
      if (forceTimer) clearTimeout(forceTimer);
      if (signal) signal.removeEventListener("abort", abort);
      try {
        if (buffer.trim()) consume(buffer);
        resolve(code ?? 1);
      } catch (error) {
        reject(error);
      }
    });
    proc.stdin?.end(`${currentDateLine()}\n\nTask: ${task}`);
    if (signal) {
      if (signal.aborted) abort();
      else signal.addEventListener("abort", abort, { once: true });
    }
  });
  return { ...state, exitCode, stderr, stopReason: aborted ? "aborted" : state.stopReason };
}
