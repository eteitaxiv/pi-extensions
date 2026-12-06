import { execFileSync } from "node:child_process";
import {
  existsSync,
  chmodSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
  rmSync,
} from "node:fs";
import { homedir } from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/** Scheduled headless Pi agents over systemd user timers. */

const PACKAGE_ROOT = path.dirname(fileURLToPath(import.meta.url));
const AGENT_DIR = process.env.PI_CODING_AGENT_DIR ?? path.join(homedir(), ".pi", "agent");
const STORE = process.env.PI_SCHEDULER_STORE ?? path.join(AGENT_DIR, "schedules");
const UNITS = process.env.PI_SCHEDULER_UNITS_DIR ?? path.join(process.env.XDG_CONFIG_HOME ?? path.join(homedir(), ".config"), "systemd", "user");
const RUNNER = process.env.PI_SCHEDULER_RUNNER ?? path.join(homedir(), ".local", "bin", "pi-ete-sched-run.mjs");
const DEFAULT_TZ = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
const DEFAULT_MODEL = process.env.PI_SCHEDULER_MODEL?.trim() || undefined;
const DEFAULT_CWD = process.cwd();
const UNIT_PREFIX = "pi-ete-sched";

function ensureSystemdResources(): void {
  mkdirSync(UNITS, { recursive: true });
  mkdirSync(path.dirname(RUNNER), { recursive: true });
  const runnerSource = path.join(PACKAGE_ROOT, "resources", "pi-ete-sched-run.mjs");
  writeFileSync(RUNNER, readFileSync(runnerSource, "utf8"), { mode: 0o755 });
  try { chmodSync(RUNNER, 0o755); } catch { /* best effort */ }
  const template = readFileSync(path.join(PACKAGE_ROOT, "resources", "pi-ete-sched@.service"), "utf8");
  writeFileSync(path.join(UNITS, `${UNIT_PREFIX}@.service`), template.replaceAll("__RUNNER__", JSON.stringify(RUNNER)));
}

export { cronToOnCalendar };


// --- process helpers ---------------------------------------------------------

function env(): NodeJS.ProcessEnv {
  const uid = typeof process.getuid === "function" ? process.getuid() : 1001;
  return {
    ...process.env,
    XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR || `/run/user/${uid}`,
  };
}

function sh(cmd: string, args: string[], opts: { ok?: boolean } = {}): string {
  try {
    return execFileSync(cmd, args, {
      encoding: "utf8",
      env: env(),
      timeout: 30_000,
      ...opts,
    }).toString();
  } catch (e: any) {
    throw new Error(
      `${cmd} ${args.join(" ")} failed: ${e.stderr?.toString().trim() || e.message}`
    );
  }
}

/** systemctl --user …, throws with stderr on failure. */
function ctl(...args: string[]): string {
  return sh("systemctl", ["--user", ...args]);
}

/** systemctl --user …, returns {ok, out} instead of throwing. */
function tryCtl(...args: string[]): { ok: boolean; out: string } {
  try {
    return { ok: true, out: ctl(...args) };
  } catch (e: any) {
    return { ok: false, out: String(e.message ?? e) };
  }
}

// --- schedule records --------------------------------------------------------

interface Sched {
  id: string;
  name: string;
  description?: string;
  promptFile: string;
  calendar: string; // full OnCalendar spec incl. timezone
  cron?: string; // original cron, if created from one
  cwd: string;
  model?: string;
  thinking?: string;
  sessionName?: string;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

interface ScheduleCreateInput {
  id: string;
  name: string;
  prompt?: string;
  promptFile?: string;
  schedule: string;
  timezone?: string;
  cwd?: string;
  model?: string;
  thinking?: string;
  sessionName?: string;
  startPaused?: boolean;
}

interface ScheduleUpdateInput extends Partial<Omit<ScheduleCreateInput, "promptFile" | "startPaused" | "schedule">> {
  id: string;
  schedule?: string;
  enabled?: boolean;
}

interface ScheduleIdInput { id: string }
interface ScheduleDeleteInput extends ScheduleIdInput { confirm: boolean }
interface ScheduleLogsInput extends ScheduleIdInput { lines?: number }

function assertValidId(id: string): void {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,60}$/.test(id) || id.includes("@"))
    throw new Error(
      `invalid schedule id '${id}': use short slugs (letters, digits, - _ .), no '@'`
    );
}

function cfgPath(id: string): string {
  return path.join(STORE, `${id}.json`);
}

function timerUnit(id: string): string {
  return `${UNIT_PREFIX}-${id}.timer`;
}

function serviceUnit(id: string): string {
  return `${UNIT_PREFIX}@${id}.service`;
}

function loadSched(id: string): Sched {
  const p = cfgPath(id);
  if (!existsSync(p)) throw new Error(`schedule '${id}' not found (${p})`);
  return JSON.parse(readFileSync(p, "utf8"));
}

function saveSched(s: Sched): void {
  writeFileSync(cfgPath(s.id), JSON.stringify(s, null, 2) + "\n");
}

function listIds(): string[] {
  if (!existsSync(STORE)) return [];
  return readdirSync(STORE)
    .filter((f) => f.endsWith(".json"))
    .map((f) => f.slice(0, -5))
    .sort();
}

// --- cron -> OnCalendar ------------------------------------------------------

const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function pad2(n: string | number): string {
  const value = String(n);
  return /^\d+$/.test(value) ? value.padStart(2, "0") : value;
}

function expandNum(field: string, label: string, lo: number, hi: number): string {
  // supports: *  n  a,b  a-b  */n  (n in [lo,hi])
  const check = (v: number) => {
    if (v < lo || v > hi)
      throw new Error(`cron ${label} value ${v} out of range ${lo}-${hi}`);
  };
  if (field === "*") return "*";
  const step = field.match(/^\*\/(\d+)$/);
  if (step) return `${lo}/${step[1]}`;
  for (const part of field.split(",")) {
    const r = part.match(/^(\d+)-(\d+)$/);
    if (r) {
      check(+r[1]);
      check(+r[2]);
    } else if (/^\d+$/.test(part)) {
      check(+part);
    } else {
      throw new Error(
        `unsupported cron ${label} field '${field}' (use *, n, a-b, a,b, or */n; ` +
          `or pass a native OnCalendar spec as 'calendar')`
      );
    }
  }
  return field;
}

function expandDow(field: string): string {
  if (field === "*") return "";
  return field
    .split(",")
    .map((p) => {
      const r = p.match(/^(\d+)-(\d+)$/);
      if (r) {
        const a = +r[1] === 7 ? 0 : +r[1];
        const b = +r[2] === 7 ? 0 : +r[2];
        const out: string[] = [];
        for (let i = a; i !== b; i = (i + 1) % 7) out.push(DOW[i]);
        out.push(DOW[b]);
        return out.join(",");
      }
      const n = +p === 7 ? 0 : +p;
      if (Number.isNaN(n) || n < 0 || n > 6)
        throw new Error(`unsupported cron DOW value '${p}'`);
      return DOW[n];
    })
    .join(",");
}

function cronToOnCalendar(cron: string, tz: string): string {
  const parts = cron.trim().split(/\s+/);
  if (parts.length !== 5)
    throw new Error(
      `cron expression must have 5 fields (min hour dom mon dow), got '${cron}'`
    );
  const [min, hour, dom, mon, dow] = parts;
  if (mon !== "*")
    throw new Error("cron month restrictions are not supported; use OnCalendar");
  if (dom !== "*" && dow !== "*")
    throw new Error(
      "cron with BOTH dom and dow restricted has OR semantics; not supported — use OnCalendar"
    );
  const time = `${pad2(expandNum(hour, "hour", 0, 23))}:${pad2(expandNum(min, "minute", 0, 59))}:00`;
  let out: string;
  if (dow !== "*") {
    out = `${expandDow(dow)} *-*-* ${time}`;
  } else if (dom !== "*") {
    out = `*-*-${expandNum(dom, "day-of-month", 1, 31)} ${time}`;
  } else {
    out = `*-*-* ${time}`;
  }
  return `${out} ${tz}`;
}

/** Validate an OnCalendar spec; returns systemd-analyze's next-elapsed line. */
function validateCalendar(cal: string): string {
  try {
    return sh("systemd-analyze", ["calendar", cal]).trim();
  } catch (e: any) {
    throw new Error(`invalid calendar '${cal}': ${e.message}`);
  }
}

// --- systemd glue ------------------------------------------------------------

function writeTimerUnit(id: string, cal: string): void {
  const s = loadSched(id);
  const unit = `[Unit]
Description=pi schedule: ${s.name} (${id})

[Timer]
OnCalendar=${cal}
Persistent=true
Unit=${serviceUnit(id)}

[Install]
WantedBy=timers.target
`;
  writeFileSync(path.join(UNITS, timerUnit(id)), unit);
}

function armTimer(id: string): void {
  ctl("daemon-reload");
  ctl("enable", "--now", timerUnit(id));
}

function disarmTimer(id: string): void {
  tryCtl("disable", "--now", timerUnit(id));
  tryCtl("stop", timerUnit(id));
}

function nextElapse(id: string): string {
  const r = tryCtl("show", timerUnit(id), "--property=NextElapseUSecRealtime");
  if (!r.ok) return "(timer not loaded)";
  const m = r.out.match(/NextElapseUSecRealtime=(.*)/);
  return m && m[1] !== "0" ? m[1].trim() : "(none)";
}

function lastRun(id: string): string {
  const r = tryCtl("show", serviceUnit(id), "--property=ExecMainExitTimestamp,ExecMainStatus,Result");
  if (!r.ok) return "(never loaded)";
  const t = r.out.match(/ExecMainExitTimestamp=(.*)/)?.[1]?.trim();
  const st = r.out.match(/ExecMainStatus=(.*)/)?.[1]?.trim();
  const res = r.out.match(/Result=(.*)/)?.[1]?.trim();
  if (!t) return "(never ran)";
  return `${t} — exit ${st} (${res})`;
}

// --- tool result helpers -----------------------------------------------------

function ok(text: string) {
  return { content: [{ type: "text" as const, text }], details: {} };
}
function fail(text: string) {
  return { content: [{ type: "text" as const, text }], details: {}, isError: true };
}

// --- extension ---------------------------------------------------------------

export default function (pi: ExtensionAPI) {
  pi.on("before_agent_start", async (event) => {
    try {
      event.systemPromptOptions.sections.scheduler =
        "Scheduled agent runs are managed by the pi-ete-scheduler extension over " +
        "systemd user timers. Tools: schedule_list, schedule_create, schedule_update, " +
        "schedule_pause / schedule_resume, schedule_delete, schedule_run, and " +
        "schedule_logs. Schedules fire headless `pi -p` agents in the schedule's cwd. " +
        "Use these tools for scheduled jobs rather than raw systemctl.";
    } catch {
      // never block an agent run
    }
  });

  pi.registerCommand("scheduler", {
    description: "Install or inspect scheduler systemd resources: /scheduler [status|install]",
    handler: async (args, ctx) => {
      try {
        const input = args.trim() || "status";
        if (input !== "status" && input !== "install") throw new Error("Usage: /scheduler [status|install]");
        if (input === "install") {
          ensureSystemdResources();
          ctl("daemon-reload");
        }
        const message = [
          `Scheduler store: ${STORE}`,
          `Systemd user units: ${UNITS}`,
          `Runner: ${RUNNER} (${existsSync(RUNNER) ? "installed" : "not installed"})`,
          `Service template: ${existsSync(path.join(UNITS, `${UNIT_PREFIX}@.service`)) ? "installed" : "not installed"}`,
          `Defaults: timezone ${DEFAULT_TZ}; model ${DEFAULT_MODEL ?? "Pi default"}; cwd ${DEFAULT_CWD}`,
          ...(input === "install" ? ["Systemd resources installed and daemon reloaded."] : []),
        ].join("\n");
        if (ctx.hasUI) ctx.ui.notify(message, "info");
        else process.stdout.write(`${message}\n`);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (ctx.hasUI) ctx.ui.notify(message, "error");
        else process.stderr.write(`${message}\n`);
      }
    },
  });

  // -- list -------------------------------------------------------------------

  pi.registerTool({
    name: "schedule_list",
    label: "Schedules: List",
    description:
      "List all scheduled pi agent runs (digests, recurring jobs): id, name, " +
      "enabled/paused, calendar, model, next fire time, and last run result. " +
      "Use this first whenever the user mentions schedules or recurring agent jobs.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    async execute() {
      try {
        const ids = listIds();
        if (!ids.length) return ok("No schedules defined (store: " + STORE + ").");
        const lines: string[] = [];
        for (const id of ids) {
          const s = loadSched(id);
          lines.push(
            `• ${id} — ${s.name}\n` +
              `    ${s.enabled ? "ENABLED" : "PAUSED"} | ${s.cron ? `cron ${s.cron} → ` : ""}${s.calendar}\n` +
              `    model: ${s.model ?? "Pi default"}${s.thinking ? ` (thinking ${s.thinking})` : ""} | cwd: ${s.cwd}\n` +
              `    next: ${nextElapse(id)}\n` +
              `    last: ${lastRun(id)}\n` +
              `    prompt: ${s.promptFile}`
          );
        }
        return ok(lines.join("\n"));
      } catch (e) {
        return fail(String(e));
      }
    },
  });

  // -- create -----------------------------------------------------------------

  pi.registerTool({
    name: "schedule_create",
    label: "Schedules: Create",
    description:
      "Create a scheduled pi agent run. The prompt runs headless (pi -p) in the " +
      "given cwd on the given cadence; its final response is archived in the " +
      "journal (schedule_logs) and its session is a normal pi session. " +
      "Provide 'prompt' text or a 'promptFile' path (exactly one). 'schedule' " +
      "accepts a 5-field cron expression ('0 11 * * 1') or a systemd OnCalendar " +
      `spec ('Mon *-*-* 11:00:00'). Timezone defaults to ${DEFAULT_TZ}.`,
    parameters: {
      type: "object",
      properties: {
        id: {
          type: "string",
          description: "Short slug used in unit names, e.g. 'music-digest'.",
        },
        name: { type: "string", description: "Human-readable schedule name." },
        prompt: { type: "string", description: "Full prompt text for the agent." },
        promptFile: {
          type: "string",
          description: "Path to a file containing the prompt (referenced, not copied).",
        },
        schedule: {
          type: "string",
          description: "Cron ('0 5 * * *') or OnCalendar ('*-*-* 05:00:00') spec.",
        },
        timezone: { type: "string", description: `IANA timezone (default ${DEFAULT_TZ}).` },
        cwd: {
          type: "string",
          description: `Working directory for the agent run (default ${DEFAULT_CWD}).`,
        },
        model: { type: "string", description: `Model id (default ${DEFAULT_MODEL ?? "Pi default"}).` },
        thinking: {
          type: "string",
          description: "Thinking level supported by the selected Pi model (optional).",
        },
        sessionName: {
          type: "string",
          description: "pi session display name prefix (default: name).",
        },
        startPaused: { type: "boolean", description: "Create but do not arm the timer." },
      },
      required: ["id", "name", "schedule"],
      additionalProperties: false,
    },
    async execute(_id, raw) {
      const p = raw as ScheduleCreateInput;
      try {
        assertValidId(p.id);
        if (existsSync(cfgPath(p.id))) throw new Error(`schedule '${p.id}' already exists`);
        if (!!p.prompt === !!p.promptFile)
          throw new Error("provide exactly one of 'prompt' or 'promptFile'");
        const tz = p.timezone || DEFAULT_TZ;
        const cwd = p.cwd || DEFAULT_CWD;
        if (!existsSync(cwd)) throw new Error(`cwd '${cwd}' does not exist`);

        let promptFile: string;
        if (p.promptFile) {
          promptFile = p.promptFile;
          if (!existsSync(promptFile)) throw new Error(`promptFile '${promptFile}' not found`);
        } else {
          mkdirSync(STORE, { recursive: true });
          promptFile = path.join(STORE, `${p.id}.prompt.md`);
          writeFileSync(promptFile, p.prompt!);
        }

        const isCron = /^[0-9*/,-\s]+$/.test(p.schedule) && p.schedule.trim().split(/\s+/).length === 5;
        const calendar = isCron ? cronToOnCalendar(p.schedule, tz) : `${p.schedule} ${tz}`;
        const validation = validateCalendar(calendar);

        mkdirSync(STORE, { recursive: true });
        const now = new Date().toISOString();
        const s: Sched = {
          id: p.id,
          name: p.name,
          promptFile,
          calendar,
          cron: isCron ? p.schedule : undefined,
          cwd,
          model: p.model || DEFAULT_MODEL,
          thinking: p.thinking,
          sessionName: p.sessionName,
          enabled: !p.startPaused,
          createdAt: now,
          updatedAt: now,
        };
        saveSched(s);
        ensureSystemdResources();
        writeTimerUnit(p.id, calendar);
        if (!p.startPaused) armTimer(p.id);

        return ok(
          `Schedule '${p.id}' created${p.startPaused ? " (paused)" : " and armed"}.\n` +
            `Calendar: ${calendar}\n${validation}\n` +
            `Next: ${p.startPaused ? "(paused — resume with schedule_resume)" : nextElapse(p.id)}\n` +
            `Test it any time with schedule_run.`
        );
      } catch (e) {
        return fail(String(e));
      }
    },
  });

  // -- update -----------------------------------------------------------------

  pi.registerTool({
    name: "schedule_update",
    label: "Schedules: Update",
    description:
      "Update an existing schedule: any of prompt, schedule (cron/OnCalendar), " +
      "timezone, cwd, model, thinking, sessionName, name. Changing the calendar " +
      "rewrites and restarts its timer. The timer keeps running unless " +
      "'enabled: false' is passed; enabled: true resumes it.",
    parameters: {
      type: "object",
      properties: {
        id: { type: "string", description: "Schedule id to update." },
        name: { type: "string" },
        prompt: { type: "string", description: "New prompt text (rewrites prompt file)." },
        schedule: { type: "string", description: "New cron or OnCalendar spec." },
        timezone: { type: "string" },
        cwd: { type: "string" },
        model: { type: "string" },
        thinking: { type: "string" },
        sessionName: { type: "string" },
        enabled: { type: "boolean", description: "Pause or resume without changing the cadence." },
      },
      required: ["id"],
      additionalProperties: false,
    },
    async execute(_id, raw) {
      const p = raw as ScheduleUpdateInput;
      try {
        const s = loadSched(p.id);
        if (p.name) s.name = p.name;
        if (p.sessionName) s.sessionName = p.sessionName;
        if (p.model !== undefined) s.model = p.model || undefined;
        if (p.cwd) {
          if (!existsSync(p.cwd)) throw new Error(`cwd '${p.cwd}' does not exist`);
          s.cwd = p.cwd;
        }
        if (p.thinking !== undefined) s.thinking = p.thinking || undefined;
        if (p.prompt !== undefined) {
          writeFileSync(s.promptFile, p.prompt);
        }
        let calendarChanged = false;
        if (p.schedule) {
          const tz = p.timezone || s.calendar.split(" ").pop() || DEFAULT_TZ;
          const isCron =
            /^[0-9*/,-\s]+$/.test(p.schedule) && p.schedule.trim().split(/\s+/).length === 5;
          s.calendar = isCron ? cronToOnCalendar(p.schedule, tz) : `${p.schedule} ${tz}`;
          s.cron = isCron ? p.schedule : undefined;
          validateCalendar(s.calendar);
          calendarChanged = true;
        } else if (p.timezone) {
          const parts = s.calendar.split(" ");
          parts[parts.length - 1] = p.timezone;
          s.calendar = parts.join(" ");
          validateCalendar(s.calendar);
          calendarChanged = true;
        }
        if (p.enabled === false) {
          disarmTimer(s.id);
          s.enabled = false;
        } else if (p.enabled === true) {
          s.enabled = true;
        }
        s.updatedAt = new Date().toISOString();
        saveSched(s);
        if (calendarChanged) {
          writeTimerUnit(s.id, s.calendar);
          if (s.enabled) armTimer(s.id);
        } else if (p.enabled === true) {
          ensureSystemdResources();
          armTimer(s.id);
        }
        return ok(
          `Schedule '${s.id}' updated.` +
            (calendarChanged ? ` New calendar: ${s.calendar}\nNext: ${nextElapse(s.id)}` : "")
        );
      } catch (e) {
        return fail(String(e));
      }
    },
  });

  // -- pause / resume -----------------------------------------------------------

  pi.registerTool({
    name: "schedule_pause",
    label: "Schedules: Pause",
    description:
      "Pause a schedule: stop and disable its timer (no runs until resumed). " +
      "Config and history are kept.",
    parameters: {
      type: "object",
      properties: { id: { type: "string", description: "Schedule id." } },
      required: ["id"],
      additionalProperties: false,
    },
    async execute(_id, raw) {
      const p = raw as ScheduleIdInput;
      try {
        const s = loadSched(p.id);
        disarmTimer(p.id);
        s.enabled = false;
        s.updatedAt = new Date().toISOString();
        saveSched(s);
        ctl("daemon-reload");
        return ok(`Schedule '${p.id}' (${s.name}) paused.`);
      } catch (e) {
        return fail(String(e));
      }
    },
  });

  pi.registerTool({
    name: "schedule_resume",
    label: "Schedules: Resume",
    description: "Resume a paused schedule: re-enable and restart its timer.",
    parameters: {
      type: "object",
      properties: { id: { type: "string", description: "Schedule id." } },
      required: ["id"],
      additionalProperties: false,
    },
    async execute(_id, raw) {
      const p = raw as ScheduleIdInput;
      try {
        const s = loadSched(p.id);
        ensureSystemdResources();
        armTimer(p.id);
        s.enabled = true;
        s.updatedAt = new Date().toISOString();
        saveSched(s);
        return ok(`Schedule '${p.id}' (${s.name}) resumed. Next: ${nextElapse(p.id)}`);
      } catch (e) {
        return fail(String(e));
      }
    },
  });

  // -- delete -------------------------------------------------------------------

  pi.registerTool({
    name: "schedule_delete",
    label: "Schedules: Delete",
    description:
      "Delete a schedule entirely: timer unit, config JSON, and its managed " +
      "prompt file (only if the prompt lives in the schedules store). Pass " +
      "confirm: true to actually delete.",
    parameters: {
      type: "object",
      properties: {
        id: { type: "string", description: "Schedule id." },
        confirm: { type: "boolean", description: "Must be true to delete." },
      },
      required: ["id", "confirm"],
      additionalProperties: false,
    },
    async execute(_id, raw) {
      const p = raw as ScheduleDeleteInput;
      try {
        if (!p.confirm) return fail("pass confirm: true to delete");
        const s = loadSched(p.id);
        disarmTimer(p.id);
        rmSync(path.join(UNITS, timerUnit(p.id)), { force: true });
        rmSync(cfgPath(p.id));
        if (s.promptFile.startsWith(STORE + path.sep)) rmSync(s.promptFile, { force: true });
        ctl("daemon-reload");
        tryCtl("reset-failed", serviceUnit(p.id));
        return ok(`Schedule '${p.id}' (${s.name}) deleted.`);
      } catch (e) {
        return fail(String(e));
      }
    },
  });

  // -- run now ------------------------------------------------------------------

  pi.registerTool({
    name: "schedule_run",
    label: "Schedules: Run Now",
    description:
      "Trigger a schedule's run immediately, without affecting its cadence. " +
      "Returns as soon as the run is started (it is not waited for) — follow up " +
      "with schedule_logs to see progress/output. The run is a normal headless " +
      "pi agent in the schedule's cwd.",
    parameters: {
      type: "object",
      properties: { id: { type: "string", description: "Schedule id." } },
      required: ["id"],
      additionalProperties: false,
    },
    async execute(_id, raw) {
      const p = raw as ScheduleIdInput;
      try {
        const s = loadSched(p.id);
        ensureSystemdResources();
        const stateResult = tryCtl("is-active", serviceUnit(p.id));
        const state = stateResult.ok ? stateResult.out.trim() : "inactive";
        if (state === "active" || state === "activating")
          return ok(
            `A run of '${p.id}' is already in progress (${state}). Watch it with schedule_logs.`
          );
        ctl("start", "--no-block", serviceUnit(p.id));
        return ok(
          `Run of '${p.id}' (${s.name}) started. It typically takes minutes — ` +
            `check with schedule_logs { id: "${p.id}" }.`
        );
      } catch (e) {
        return fail(String(e));
      }
    },
  });

  // -- logs ---------------------------------------------------------------------

  pi.registerTool({
    name: "schedule_logs",
    label: "Schedules: Logs",
    description:
      "Show the journal of a schedule's runs — including the headless agent's " +
      "stdout (its final response text) and any errors. Use after schedule_run " +
      "or to inspect past runs and failures.",
    parameters: {
      type: "object",
      properties: {
        id: { type: "string", description: "Schedule id." },
        lines: { type: "number", description: "Journal lines to show (default 60)." },
      },
      required: ["id"],
      additionalProperties: false,
    },
    async execute(_id, raw) {
      const p = raw as ScheduleLogsInput;
      try {
        loadSched(p.id); // existence check
        const n = Math.min(Math.max(p.lines ?? 60, 5), 500);
        const out = sh("journalctl", [
          "--user",
          "-u",
          serviceUnit(p.id),
          "-n",
          String(n),
          "--no-pager",
        ]);
        return ok(out || "(no journal output yet — never ran?)");
      } catch (e) {
        return fail(String(e));
      }
    },
  });
}
