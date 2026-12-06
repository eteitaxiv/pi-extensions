/**
 * End-to-end test suite for pi-ocr.
 *
 * Verifies every routing branch, parameter, format, and error path against
 * the live Tika container and the Mistral API. Run:
 *
 *   node tests/e2e.mjs
 *
 * Requires: Tika at the configured URL, a Mistral key in ~/.pi/ocr-config.json,
 * and the fixture files under /tmp (see tests/make-fixtures.sh).
 */

import { existsSync, readFileSync, unlinkSync, copyFileSync, mkdirSync, rmSync, mkdtempSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
// Isolate all configuration and generated output from the developer's real home.
const testHome = mkdtempSync(join(tmpdir(), "pi-ete-ocr-live-"));
process.env.HOME = testHome;
process.env.PI_OCR_CONFIG = join(testHome, ".pi", "ocr-config.json");
const { OcrTool } = await import("../src/tools/ocr.ts");
const { OcrConfigTool } = await import("../src/tools/ocr-config.ts");

const signal = () => AbortSignal.timeout(300_000);
let passed = 0;
let failed = 0;
const failures = [];

function check(cond, name, extra = "") {
  if (cond) {
    passed++;
    console.log(`  PASS  ${name}`);
  } else {
    failed++;
    failures.push(name);
    console.log(`  FAIL  ${name}${extra ? ` — ${extra}` : ""}`);
  }
}

async function expectThrow(fn, name, match) {
  try {
    await fn();
    check(false, name, "did not throw");
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    check(match ? match.test(msg) : true, name, match ? `msg: ${msg.slice(0, 120)}` : "");
  }
}

const run = (params) => OcrTool.execute("test", params, signal());

console.log("\n== 1. config status ==");
{
  const r = await OcrConfigTool.execute("t", {}, signal());
  const d = r.details;
  check(d.tikaReachable === true, "Tika reachable", `version: ${d.tikaVersion}`);
  check(d.mistralKeyConfigured === true, "Mistral key configured");
  check(d.mistralModel === "mistral-ocr-4-1", "model is mistral-ocr-4-1");
}

console.log("\n== 2. auto routing ==");
{
  const r = await run({ path: "/tmp/scan.pdf", max_chars: 3000 });
  check(r.details.backend === "mistral", "scanned PDF -> mistral", r.details.routing);
  check(r.content[0].text.includes("SÖZLEŞMESİ"), "Turkish diacritics present (mistral)");
}
{
  const r = await run({ path: "/tmp/digital.pdf" });
  check(r.details.backend === "tika", "digital PDF -> tika", r.details.routing);
  check(r.content[0].text.includes("Hello digital world"), "digital PDF text extracted");
}
{
  const r = await run({ path: "/tmp/ocrpage-1.png", max_chars: 2000 });
  check(r.details.backend === "mistral", "raster image -> mistral", r.details.routing);
  check(r.content[0].text.includes("SÖZLEŞMESİ"), "image OCR has diacritics");
}
{
  const r = await run({ path: "/tmp/test.txt" });
  check(r.details.backend === "tika", "txt -> tika", r.details.routing);
  check(r.content[0].text.includes("vekaletname"), "txt content extracted");
}
{
  const r = await run({ path: "/tmp/test.html" });
  check(r.details.backend === "tika", "html -> tika", r.details.routing);
  check(r.content[0].text.includes("gizlilik"), "html content extracted");
}
{
  const r = await run({ path: "/tmp/test.docx" });
  check(r.details.backend === "tika", "docx -> tika", r.details.routing);
  check(r.content[0].text.includes("sözleşme"), "docx content extracted (Turkish intact)");
}

console.log("\n== 3. forced backends ==");
{
  const r = await run({ path: "/tmp/scan.pdf", backend: "tika", max_chars: 3000 });
  check(r.details.backend === "tika", "forced tika honored");
  check(r.content[0].text.includes("SÖZLEŞMESİ"), "forced tika OCR uses tur+eng");
}
{
  const r = await run({ path: "/tmp/scan.pdf", backend: "mistral", max_chars: 3000 });
  check(r.details.backend === "mistral", "forced mistral honored");
  check(r.content[0].text.startsWith("[ocr]") && r.content[0].text.includes("TEDARİK"), "forced mistral markdown");
}

console.log("\n== 4. multi-page + pages param ==");
{
  const r = await run({ path: "/tmp/scan2.pdf", max_chars: 3000 });
  check(r.details.backend === "mistral", "2-page scan -> mistral");
  check(r.details.pages.length === 2, "2 pages returned", `got ${r.details.pages.length}`);
  check(r.content[0].text.includes("Page 2"), "page separator present in output");
}
{
  const r = await run({ path: "/tmp/scan2.pdf", pages: [1], max_chars: 3000 });
  check(r.details.pages.length === 1 && r.details.pages[0].index === 1, "pages:[1] returns only page 2", JSON.stringify(r.details.pages.map((p) => p.index)));
}

console.log("\n== 5. path handling ==");
process.chdir("/tmp");
{
  const r = await run({ path: "scan.pdf", max_chars: 500 });
  check(r.details.backend === "mistral", "relative path resolves");
}
{
  // ~ expansion: place a fixture under $HOME for the test, clean up after
  const home = homedir();
  const tdir = join(home, ".pi", "tmp", "pi-ocr-e2e");
  mkdirSync(tdir, { recursive: true });
  copyFileSync("/tmp/scan.pdf", join(tdir, "scan.pdf"));
  const r = await run({ path: "~/.pi/tmp/pi-ocr-e2e/scan.pdf", max_chars: 500 });
  check(r.details.backend === "mistral", "~ path expands");
  rmSync(tdir, { recursive: true, force: true });
}

console.log("\n== 6. output control ==");
{
  const out = "/tmp/ocr-e2e-save.md";
  if (existsSync(out)) unlinkSync(out);
  const r = await run({ path: "/tmp/digital.pdf", save_to: out });
  check(existsSync(out), "save_to writes file");
  check(readFileSync(out, "utf-8").includes("Hello digital world"), "saved content correct");
  check(r.details.savedTo === out, "savedTo reported");
}
{
  const r = await run({ path: "/tmp/scan2.pdf", max_chars: 200 });
  check(r.details.truncated === true, "truncation flag set");
  check(!!r.details.savedTo && existsSync(r.details.savedTo), "full text saved on truncation");
  check(r.content[0].text.includes("truncated at"), "truncation notice in content");
}

console.log("\n== 7. error paths ==");
await expectThrow(() => run({ path: "/tmp/does-not-exist.pdf" }), "missing file throws", /not found/i);
await expectThrow(
  () => run({ path: "/tmp/test.txt", backend: "mistral" }),
  "mistral on txt throws (unsupported)",
  /only supports/i,
);

console.log("\n== 8. Tika failure fallback ==");
{
  // Point Tika at a dead port; scans must still go through Mistral.
  await OcrConfigTool.execute("t", { action: "set", tika_url: "http://127.0.0.1:9" }, signal());
  const r = await run({ path: "/tmp/scan.pdf", max_chars: 1000 });
  check(r.details.backend === "mistral", "scan still OCRd when Tika is down", r.details.routing);
  check(/tika unavailable|tika failed/i.test(r.details.routing), "routing reason mentions Tika failure");
  await expectThrow(() => run({ path: "/tmp/test.txt" }), "txt errors honestly when Tika down (Mistral can't help)", /tika/i);
  {
    // A PDF can still fall back to Mistral when Tika is down.
    const r = await run({ path: "/tmp/digital.pdf" });
    check(r.details.backend === "mistral", "PDF falls back to Mistral when Tika is down", r.details.routing);
  }
  // restore
  await OcrConfigTool.execute("t", { action: "set", tika_url: "http://127.0.0.1:9998" }, signal());
  const s = await OcrConfigTool.execute("t", {}, signal());
  check(s.details.tikaReachable === true, "config restored, Tika reachable again");
}

console.log("\n== 9. Mistral API feature parameters ==");
{
  // pages as a range string
  const r = await run({ path: "/tmp/scan2.pdf", pages: "1", max_chars: 3000 });
  check(r.details.pages.length === 1 && r.details.pages[0].index === 1, "pages:'1' (string) returns only page 2", JSON.stringify(r.details.pages.map((p) => p.index)));
}
{
  // header/footer extraction
  const r = await run({ path: "/tmp/hdrfooter.pdf", backend: "mistral", extract_header: true, extract_footer: true });
  check(r.details.pages[0].header === "HEADER TEST LINE", "extract_header returns header", JSON.stringify(r.details.pages[0]));
  check(r.details.pages[0].footer === "footer page 1", "extract_footer returns footer");
  check(r.content[0].text.includes("[header] HEADER TEST LINE"), "header rendered in text");
  check(r.content[0].text.includes("[footer] footer page 1"), "footer rendered in text");
}
{
  // confidence scores
  const r = await run({ path: "/tmp/scan.pdf", confidence_granularity: "page", max_chars: 500 });
  check(typeof r.details.pages[0].confidence?.average === "number", "confidence summary present", JSON.stringify(r.details.pages[0].confidence));
}
{
  // structured document annotation
  const r = await run({
    path: "/tmp/scan.pdf",
    annotation_prompt: "Extract the contract number (field contract_no) and the city named in the document (field city).",
    annotation_schema: {
      type: "object",
      properties: { contract_no: { type: "string" }, city: { type: "string" } },
      required: ["contract_no", "city"],
    },
    max_chars: 1500,
  });
  check(r.details.annotation !== undefined, "document_annotation returned");
  let parsed;
  try { parsed = JSON.parse(r.details.annotation); } catch { /* fallthrough */ }
  check(parsed !== undefined, "annotation parses as JSON", String(r.details.annotation).slice(0, 120));
  check(parsed?.contract_no?.includes("2026/123") && /stanbul|stanbul/i.test(parsed?.city ?? ""), "annotation extracts contract_no and city", JSON.stringify(parsed));
  check(r.content[0].text.includes("## Document annotation"), "annotation rendered in text");
}
{
  // table_format html
  const r = await run({ path: "/tmp/scan.pdf", table_format: "html", max_chars: 4000 });
  const full = r.details.savedTo ? readFileSync(r.details.savedTo, "utf-8") : r.content[0].text;
  check(/<table|<td|<th/i.test(full), "table_format html produces HTML tables");
}
{
  // include_image_base64 -> images saved to disk
  const r = await run({ path: "/tmp/scan.pdf", include_image_base64: true, max_chars: 500 });
  check(Array.isArray(r.details.images) && r.details.images.length > 0, "embedded image extracted", JSON.stringify(r.details.images));
  check((r.details.images ?? []).every((p) => existsSync(p)), "extracted images exist on disk");
  check(r.content[0].text.includes("extracted images"), "image paths reported in content");
}
{
  // mistral-only params on a Tika-routed document -> warning
  const r = await run({ path: "/tmp/digital.pdf", extract_header: true });
  check(r.details.backend === "tika", "digital PDF still routes to tika");
  check(/ignored/i.test(r.details.warning ?? ""), "mistral-only params warned as ignored", r.details.warning);
}
await expectThrow(
  () => run({ path: "/tmp/scan.pdf", annotation_prompt: "extract things" }),
  "annotation_prompt without schema throws",
  /annotation_schema/,
);
await expectThrow(
  () => run({ path: "/tmp/scan.pdf", annotation_schema: { type: "object" } }),
  "annotation_schema without prompt throws",
  /annotation_prompt/,
);

console.log(`\n===== ${passed} passed, ${failed} failed =====`);
rmSync(testHome, { recursive: true, force: true });
if (failed > 0) {
  console.log("FAILURES:", failures.join(" | "));
  process.exit(1);
}
