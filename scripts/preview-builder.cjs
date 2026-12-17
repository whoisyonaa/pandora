"use strict";
const { spawnSync } = require("node:child_process");
const path = require("node:path");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { previewSources } = require("./preview-sources.cjs");

if (process.platform !== "win32" || process.arch !== "x64") throw new Error("Windows x64 required");
const root = fs.realpathSync(path.resolve(__dirname, ".."));
const dist = path.join(root, "dist");
const release = path.join(root, "release");
const spec = require("../package.json");
const electron = require("../node_modules/electron/package.json");
if (!fs.existsSync(path.join(root, "node_modules/electron/dist/electron.exe"))) throw new Error("Run npm run prepare:electron first");
if (!fs.existsSync(path.join(dist, "index.html"))) throw new Error("Run npm run build first");
assert.equal(electron.version, require("../package-lock.json").packages["node_modules/electron"].version);
fs.mkdirSync(release, { recursive: true });
assert.equal(fs.realpathSync(release), release);
const stage = fs.mkdtempSync(path.join(release, "preview-stage-"));
const env = {};
for (const key of Object.keys(process.env)) {
  if (/^(?:PATH|PATHEXT|SystemRoot|SystemDrive|COMSPEC|TEMP|TMP|TMPDIR|USERPROFILE|HOMEDRIVE|HOMEPATH|APPDATA|LOCALAPPDATA|ProgramFiles(?:\(x86\))?|PROGRAMDATA|WINDIR|OS|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS|PUBLIC|USERNAME|LANG|HTTPS?_PROXY|NO_PROXY|CI)$/i.test(key))
    env[key] = process.env[key];
}
env.CSC_IDENTITY_AUTO_DISCOVERY = "false";
env.ELECTRON_BUILDER_CACHE = path.join(release, "build-cache/packager");
env.npm_config_ignore_scripts = "true";
env.PANDORA_STAGE = stage;

function copy(name) {
  const source = path.join(root, name);
  const target = path.join(stage, name);
  assert.equal(fs.realpathSync(source), source);
  assert(fs.lstatSync(source).isFile());
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.copyFileSync(source, target, fs.constants.COPYFILE_EXCL);
}
try {
  // Vite bundles the UI and all of its dependencies. The privileged process only
  // uses Electron and Node built-ins. Do not ship the build-time dependency tree.
  for (const relative of previewSources(root)) copy(relative);
  fs.writeFileSync(path.join(stage, "package.json"), JSON.stringify({
    name: "pandora-preview", productName: "Pandora Preview", pandoraPreview: true,
    private: true, type: spec.type, main: spec.main, version: spec.version, description: spec.description,
    license: spec.license, author: spec.author,
  }));
  const result = spawnSync(process.execPath, [
    path.join(root, "node_modules/electron-builder/out/cli/cli.js"), "--config", "electron-builder.preview.cjs",
    "--win", "portable", "--x64", "--publish", "never",
  ], { cwd: root, env, windowsHide: true, stdio: "inherit" });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} finally {
  assert.equal(fs.realpathSync(stage), stage);
  assert.equal(path.dirname(stage), release);
  assert(/^preview-stage-[a-zA-Z0-9]+$/.test(path.basename(stage)));
  fs.rmSync(stage, { recursive: true, maxRetries: 5 });
}
