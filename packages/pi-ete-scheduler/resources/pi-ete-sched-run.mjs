#!/usr/bin/env node
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";

const id = process.argv[2] ?? "";
if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,60}$/.test(id) || id.includes("@")) {
  console.error("[pi-ete-scheduler] invalid or missing schedule id");
  process.exit(2);
}
const agentDir = process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent");
const store = process.env.PI_SCHEDULER_STORE ?? join(agentDir, "schedules");
const configPath = join(store, `${id}.json`);
if (!existsSync(configPath)) {
  console.error(`[pi-ete-scheduler] schedule '${id}' not found at ${configPath}`);
  process.exit(1);
}

try {
  const config = JSON.parse(readFileSync(configPath, "utf8"));
  if (!config.promptFile || !existsSync(config.promptFile)) throw new Error(`prompt file missing: ${config.promptFile}`);
  if (!config.cwd || !existsSync(config.cwd)) throw new Error(`working directory missing: ${config.cwd}`);
  const prompt = readFileSync(config.promptFile, "utf8");
  const name = `${config.sessionName ?? config.name ?? id} -- ${new Date().toISOString().slice(0, 10)}`;
  const args = ["-p", "-a"];
  if (typeof config.model === "string" && config.model.trim()) args.push("--model", config.model);
  if (typeof config.thinking === "string" && config.thinking.trim()) args.push("--thinking", config.thinking);
  args.push("--name", name, "--", prompt);
  console.error(`[pi-ete-scheduler] starting '${id}' in ${config.cwd}${config.model ? ` (model: ${config.model})` : " (Pi default model)"}`);
  const child = spawn(process.env.PI_SCHEDULER_PI ?? "pi", args, { cwd: config.cwd, stdio: "inherit", shell: false });
  child.on("error", (error) => {
    console.error(`[pi-ete-scheduler] failed to start Pi: ${error.message}`);
    process.exitCode = 1;
  });
  child.on("close", (code, signal) => {
    process.exitCode = code ?? (signal ? 128 : 1);
  });
} catch (error) {
  console.error(`[pi-ete-scheduler] ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
