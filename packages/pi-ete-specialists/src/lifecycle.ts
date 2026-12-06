/**
 * Specialist lifecycle: installing packaged example definitions and deleting
 * loaded definitions.
 *
 * Both operations are confined to the configured agents directory. Names are
 * validated before any path is built, destinations are checked to be direct
 * children of that directory, and deletion additionally requires that the
 * definition is one the extension loaded. Uses only Node built-ins so the
 * logic is unit-testable without the Pi host.
 */
import { constants as fsConstants } from "node:fs";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { type AgentDef, specialistFilePath } from "./agents.ts";

/** Packaged example definitions under examples/<name>.md. */
export const EXAMPLE_NAMES = ["quill", "anvil"] as const;
export type ExampleName = (typeof EXAMPLE_NAMES)[number];

export type InstallResult =
  | { ok: true; name: ExampleName; path: string }
  | { ok: false; reason: "unknown-example" | "missing-example" | "exists" | "invalid-path" | "io-error"; message: string };

export type DeleteResult =
  | { ok: true; name: string; path: string }
  | { ok: false; reason: "invalid-name" | "outside-agents-dir" | "missing" | "not-a-file" | "io-error"; message: string };

/** The package's examples/ directory, resolved relative to this module. */
export function resolveExamplesDir(moduleUrl: string = import.meta.url): string {
  return fileURLToPath(new URL("../examples/", moduleUrl));
}

function ioMessage(error: unknown): string {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return code ? `${code}` : error instanceof Error ? error.message : String(error);
}

function isWithin(parent: string, child: string): boolean {
  const relative = path.relative(parent, child);
  return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
}

/**
 * Copies the packaged example `example` to `<agentsDir>/<example>.md`.
 * The directory is created when missing. An existing file is never
 * overwritten: the copy uses exclusive creation, so a race cannot clobber it.
 */
export function installExample(agentsDir: string, example: string, examplesDir: string): InstallResult {
  const canonical = EXAMPLE_NAMES.find((candidate) => candidate === example.trim().toLowerCase());
  if (!canonical) {
    return {
      ok: false,
      reason: "unknown-example",
      message: `Unknown example '${example.trim()}'. Available examples: ${EXAMPLE_NAMES.join(", ")}.`,
    };
  }
  const dir = path.resolve(agentsDir);
  const target = specialistFilePath(dir, canonical);
  if (!target) {
    return { ok: false, reason: "invalid-path", message: `Refusing to write '${canonical}' outside ${dir}.` };
  }
  const source = path.join(examplesDir, `${canonical}.md`);
  let sourceIsFile = false;
  try {
    sourceIsFile = fs.statSync(source).isFile();
  } catch {
    sourceIsFile = false;
  }
  if (!sourceIsFile) {
    return { ok: false, reason: "missing-example", message: `Packaged example '${canonical}' is missing at ${source}.` };
  }
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch (error) {
    return { ok: false, reason: "io-error", message: `Cannot create agents directory ${dir}: ${ioMessage(error)}` };
  }
  try {
    fs.copyFileSync(source, target, fsConstants.COPYFILE_EXCL);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") {
      return {
        ok: false,
        reason: "exists",
        message: `${target} already exists; nothing was overwritten. Remove or rename it first` +
          ` (for a loaded copy: /specialist delete ${canonical} --yes).`,
      };
    }
    return { ok: false, reason: "io-error", message: `Cannot write ${target}: ${ioMessage(error)}` };
  }
  return { ok: true, name: canonical, path: target };
}

/**
 * Deletes the file a loaded specialist was read from. That file must be a
 * direct child of the agents directory (normally `<name>.md`; a different
 * file name is fine when `name:` is set), and a regular file must really
 * live inside the agents directory (symlinked directories are followed). A
 * symlinked definition is unlinked itself; its target is never touched.
 */
export function deleteAgent(agentsDir: string, agent: AgentDef): DeleteResult {
  const dir = path.resolve(agentsDir);
  if (!specialistFilePath(dir, agent.name)) {
    return { ok: false, reason: "invalid-name", message: `Refusing to delete '${agent.name}': not a valid specialist name.` };
  }
  const target = path.resolve(agent.sourcePath);
  if (path.dirname(target) !== dir) {
    return {
      ok: false,
      reason: "outside-agents-dir",
      message: `Refusing to delete ${agent.sourcePath}: only definitions directly inside ${dir} can be deleted.`,
    };
  }
  let stats: fs.Stats;
  try {
    stats = fs.lstatSync(target);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") {
      return { ok: false, reason: "missing", message: `${target} does not exist; it will disappear from the roster after /reload or a restart.` };
    }
    return { ok: false, reason: "io-error", message: `Cannot inspect ${target}: ${ioMessage(error)}` };
  }
  try {
    if (!stats.isSymbolicLink()) {
      if (!stats.isFile()) {
        return { ok: false, reason: "not-a-file", message: `Refusing to delete ${target}: not a regular file.` };
      }
      const realDir = fs.realpathSync(dir);
      const realTarget = fs.realpathSync(target);
      if (!isWithin(realDir, realTarget)) {
        return {
          ok: false,
          reason: "outside-agents-dir",
          message: `Refusing to delete ${target}: it resolves outside the agents directory ${realDir}.`,
        };
      }
    }
    fs.unlinkSync(target);
  } catch (error) {
    return { ok: false, reason: "io-error", message: `Cannot delete ${target}: ${ioMessage(error)}` };
  }
  return { ok: true, name: agent.name, path: target };
}
