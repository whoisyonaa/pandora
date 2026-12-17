"use strict";
/**
 * Release gate. An ordinary Vitest exit code can still mean a skipped file,
 * a narrowed include pattern or a green suite with pending tests. The targeted
 * developer command (npm test -- ...) stays unchanged.
 */
const { strict: assert } = require("node:assert");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const root = path.resolve(__dirname, "..");
const required = [
  "src/app/__tests__/compatibility.test.ts",
  "src/app/__tests__/connectivity.test.ts",
  "src/app/__tests__/durability.test.ts",
  "src/app/__tests__/export.test.ts",
  "src/app/__tests__/recovery.test.ts",
  "src/app/__tests__/requirements.test.ts",
  "src/app/__tests__/store.test.ts",
  "src/app/__tests__/sync.test.ts",
  "src/app/__tests__/koofr.test.ts",
  "src/app/__tests__/updates.test.ts",
  "src/app/__tests__/parallel-receipts.test.ts",
  "src/core/__tests__/crypto.test.ts",
  "src/core/__tests__/derivation.test.ts",
  "src/core/__tests__/encoding.test.ts",
  "src/core/__tests__/features.test.ts",
  "src/core/__tests__/folder-restore.test.ts",
  "src/core/__tests__/large-vault.test.ts",
  "src/core/__tests__/legacy.test.ts",
  "src/core/__tests__/merge.test.ts",
  "src/core/__tests__/tools.test.ts",
  "src/ui/__tests__/App.test.tsx",
  "src/ui/__tests__/Autofill.test.tsx",
  "src/ui/__tests__/Collections.test.tsx",
  "src/ui/__tests__/Controls.test.tsx",
  "src/ui/__tests__/EntryList.test.tsx",
  "src/ui/__tests__/Generator.test.tsx",
  "src/ui/__tests__/Mobile.test.tsx",
  "src/ui/__tests__/Theme.test.ts",
  "src/ui/__tests__/VerifiedActions.test.tsx",
  "src/ui/__tests__/KoofrSetup.test.tsx",
  "src/ui/__tests__/PandoraConnections.test.tsx",
];
const dav = "scripts/e2e/webdav.live.ts";
const server = "scripts/e2e/sync.live.ts";
const suites = {
  unit: { files: required, minimum: 327, args: [] },
  webdav: { files: [dav], minimum: 10, args: ["--config", "vite.live.config.ts", dav] },
  live: { files: [dav, server], minimum: 25, args: ["--config", "vite.live.config.ts"] },
};

function verify(report, suite) {
  assert(report.success && !report.numFailedTests && !report.numPendingTests && !report.numTodoTests,
    "Vitest reported failures or pending tests");
  const seen = new Set();
  let passed = 0;
  for (const result of report.testResults) {
    const name = path.relative(root, result.name).split(path.sep).join("/");
    assert(!seen.has(name), "Duplicate test file: " + name);
    seen.add(name);
    assert(result.status === "passed" && result.assertionResults.length > 0, "No passing cases: " + name);
    for (const test of result.assertionResults) {
      assert(test.status === "passed", "Non-passing case: " + name);
      passed++;
    }
  }
  for (const file of suite.files) assert(seen.has(file), "Missing required test file: " + file);
  assert(passed >= suite.minimum && passed === report.numTotalTests && passed === report.numPassedTests,
    "Required test count was not reached");
  return { passed, files: seen.size };
}

function run(name) {
  assert(Object.hasOwn(suites, name) && process.argv.length === 3, "Expected unit, live or webdav");
  const suite = suites[name];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pandora-results-"));
  const file = path.join(dir, "results.json");
  try {
    const result = spawnSync(process.execPath, [
      path.join(root, "node_modules", "vitest", "vitest.mjs"), "run", ...suite.args,
      "--allowOnly=false", "--reporter=default", "--reporter=json", "--outputFile.json=" + file,
    ], { cwd: root, stdio: "inherit", windowsHide: true });
    if (result.error) throw result.error;
    assert.equal(result.status, 0, "Vitest process did not finish successfully");
    const summary = verify(JSON.parse(fs.readFileSync(file, "utf8")), suite);
    console.log("PASS " + name + ": " + summary.passed + " tests in " + summary.files + (summary.files === 1 ? " file" : " files") + ", none skipped.");
  } finally {
    if (fs.existsSync(file)) fs.unlinkSync(file);
    fs.rmdirSync(dir);
  }
}
if (require.main === module) run(process.argv[2]);
else module.exports = { verify };
