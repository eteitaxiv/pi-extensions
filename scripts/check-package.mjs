import { lstatSync, readFileSync, readdirSync, existsSync } from "node:fs";
import { extname, join, relative, resolve } from "node:path";

const HOST_MODULES = new Set([
  "@earendil-works/pi-ai",
  "@earendil-works/pi-agent-core",
  "@earendil-works/pi-coding-agent",
  "@earendil-works/pi-tui",
  "typebox",
]);
const SKIP_DIRS = new Set(["node_modules", ".git", "coverage", "dist"]);
const TEXT_EXTENSIONS = new Set([".ts", ".js", ".mjs", ".cjs", ".json", ".md", ".txt", ".yaml", ".yml", ".sh"]);
const FORBIDDEN = [
  { label: "personal absolute path", pattern: /\/(?:home|Users)\/(?:gerge|muratcan)(?:\/|["'`])/i },
  { label: "private domain", pattern: /muratcansimsek\.(?:tr|com)|(?:^|[.\w-])past\.ist/i },
  { label: "private tailnet address", pattern: /100\.124\.\d{1,3}\.\d{1,3}/ },
  { label: "GoModel credential", pattern: /sk_gom_[A-Za-z0-9_-]{12,}/ },
  { label: "OpenAI-style credential", pattern: /\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}\b/ },
  { label: "long hexadecimal credential", pattern: /\b[a-f0-9]{48,}\b/i },
];
const RUNTIME_FILES = new Set([".env", "auth.json", "settings.json", "models-store.json"]);

let failures = 0;
let checkedFiles = 0;
const packages = process.argv.slice(2);
if (!packages.length) {
  console.error("Usage: node scripts/check-package.mjs <package-directory> [...]");
  process.exit(2);
}

function fail(packageDir, message) {
  failures += 1;
  console.error(`FAIL ${packageDir}: ${message}`);
}

function walk(packageDir, directory, onFile) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const path = join(directory, entry.name);
    if (entry.isSymbolicLink()) {
      fail(packageDir, `symlink is not allowed in the public source tree: ${relative(packageDir, path)}`);
    } else if (entry.isDirectory()) {
      walk(packageDir, path, onFile);
    } else if (entry.isFile()) {
      onFile(path);
    }
  }
}

for (const argument of packages) {
  const packageDir = resolve(argument);
  if (!existsSync(packageDir) || !lstatSync(packageDir).isDirectory()) continue;
  const manifestPath = join(packageDir, "package.json");
  if (!existsSync(manifestPath)) {
    fail(packageDir, "missing package.json");
    continue;
  }
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  for (const field of ["name", "version", "description", "license"]) {
    if (!manifest[field]) fail(packageDir, `manifest is missing ${field}`);
  }
  if (!manifest.keywords?.includes("pi-package")) fail(packageDir, "manifest lacks the pi-package keyword");
  if (!Array.isArray(manifest.pi?.extensions) || manifest.pi.extensions.length === 0) {
    fail(packageDir, "manifest declares no pi.extensions entry point");
  }
  for (const file of ["README.md", "LICENSE", "CHANGELOG.md"]) {
    if (!existsSync(join(packageDir, file))) fail(packageDir, `missing ${file}`);
  }
  for (const directory of ["src", "skills", "examples", "resources"]) {
    if (existsSync(join(packageDir, directory)) && !manifest.files?.includes(`${directory}/`)) {
      fail(packageDir, `${directory}/ exists but is omitted from the npm files allowlist`);
    }
  }
  for (const hostModule of HOST_MODULES) {
    if (manifest.dependencies?.[hostModule]) {
      fail(packageDir, `${hostModule} is host-provided and must be a peer dependency, not a runtime dependency`);
    }
  }

  const sourceText = [];
  walk(packageDir, packageDir, (path) => {
    checkedFiles += 1;
    const name = relative(packageDir, path);
    if (RUNTIME_FILES.has(name) || name.endsWith("-config.json")) {
      fail(packageDir, `runtime configuration must not be packaged: ${name}`);
    }
    if (!TEXT_EXTENSIONS.has(extname(name)) || lstatSync(path).size > 2_000_000) return;
    const text = readFileSync(path, "utf8");
    if (!name.startsWith("tests/") && /\.[cm]?[jt]s$/.test(name)) sourceText.push(text);
    for (const { label, pattern } of FORBIDDEN) {
      if (pattern.test(text)) fail(packageDir, `${label} detected in ${name}`);
    }
  });

  const imports = new Set();
  for (const text of sourceText) {
    for (const match of text.matchAll(/from\s+["']([^"']+)["']|import\s*\(\s*["']([^"']+)["']/g)) {
      const specifier = match[1] ?? match[2];
      if (specifier.startsWith("@earendil-works/")) imports.add(specifier);
      if (specifier === "typebox" || specifier.startsWith("typebox/")) imports.add("typebox");
    }
  }
  for (const hostModule of imports) {
    if (HOST_MODULES.has(hostModule) && manifest.peerDependencies?.[hostModule] !== "*") {
      fail(packageDir, `${hostModule} is imported but not declared as peer dependency "*"`);
    }
  }
  console.log(`Checked ${packageDir}`);
}

if (failures) {
  console.error(`\n${failures} publication hygiene failure(s) across ${checkedFiles} file(s).`);
  process.exit(1);
}
console.log(`\nPublication hygiene checks passed across ${checkedFiles} file(s).`);
