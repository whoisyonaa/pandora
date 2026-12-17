"use strict";
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { previewSources } = require("./preview-sources.cjs");
const { verifyIsolatedSetup } = require("./setup-check.cjs");

async function main() {
  const argv = process.argv.slice(2);
  const qa = argv.length === 1 && argv[0] === "--qa";
  assert(argv.length === 0 || qa, "Usage: setup-builder.cjs [--qa]");
  assert(process.platform === "win32" && process.arch === "x64");
  const root = fs.realpathSync(path.join(__dirname, ".."));
  const release = path.join(root, "release");
  if (!fs.existsSync(release) && !qa) fs.mkdirSync(release);
  assert.equal(fs.realpathSync(release), release);
  const out = path.join(release, "update");
  if (!fs.existsSync(out)) fs.mkdirSync(out);
  assert.equal(fs.realpathSync(out), out);
  const spec = require("../package.json");
  const electron = require("../node_modules/electron/package.json");
  assert.equal(electron.version, require("../package-lock.json").packages["node_modules/electron"].version);
  assert(fs.lstatSync(path.join(root, "node_modules/electron/dist/electron.exe")).isFile());
  const setup = path.join(out, "Pandora-Setup-" + spec.version + ".exe");
  const unpacked = path.join(out, "win-unpacked");
  if (qa) {
    assert(fs.lstatSync(setup).isFile());
    assert.equal(fs.realpathSync(unpacked), unpacked);
  } else {
    assert(!fs.existsSync(setup) && !fs.existsSync(unpacked), "Preserve existing setup outputs before a new build");
  }

  const stage = fs.mkdtempSync(path.join(release, "setup-stage-"));
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (/^(PATH|PATHEXT|SystemRoot|SystemDrive|COMSPEC|TEMP|TMP|TMPDIR|USERPROFILE|HOMEDRIVE|HOMEPATH|APPDATA|LOCALAPPDATA|ProgramFiles(?:\(x86\))?|PROGRAMDATA|WINDIR|OS|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS|PUBLIC|USERNAME|LANG|CI)$/i.test(key)) env[key] = value;
  }
  Object.assign(env, {
    CSC_IDENTITY_AUTO_DISCOVERY: "false",
    ELECTRON_BUILDER_CACHE: path.join(release, "build-cache/packager"),
    npm_config_ignore_scripts: "true",
    PANDORA_STAGE: stage,
    PANDORA_SETUP_QA: qa ? "1" : "0",
  });

  try {
    for (const name of previewSources(root)) {
      const source = path.join(root, name);
      const target = path.join(stage, name);
      assert.equal(fs.realpathSync(source), source);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.copyFileSync(source, target, fs.constants.COPYFILE_EXCL);
    }
    fs.writeFileSync(path.join(stage, "package.json"), JSON.stringify({
      name: "pandora", productName: "Pandora", private: true, type: spec.type, main: spec.main, version: spec.version,
      description: spec.description, license: spec.license, author: spec.author,
    }), { flag: "wx" });
    const args = [path.join(root, "node_modules/electron-builder/out/cli/cli.js"),
      "--config", "electron-builder.setup.cjs", "--win", "nsis", "--x64", "--publish", "never"];
    if (qa) {
      const source = path.join(stage, "exact-candidate-payload");
      fs.cpSync(unpacked, source, { recursive: true, force: false, errorOnExist: true,
        filter: candidate => {
          assert.equal(fs.realpathSync(candidate), candidate, "Redirected build payload");
          return true;
        },
      });
      const probe = path.join(source, "PandoraSetupQaProbe.exe");
      assert(!fs.existsSync(probe));
      fs.renameSync(path.join(source, "Pandora.exe"), probe);
      args.push("--prepackaged", source);
    }
    const built = spawnSync(process.execPath, args, { cwd: root, env, windowsHide: true, stdio: "inherit", timeout: 500_000 });
    if (built.error) throw built.error;
    assert.equal(built.status, 0, "NSIS failed");
    if (qa) await verifyIsolatedSetup(root, stage, spec.version);
    else assert.equal(fs.realpathSync(setup), setup, "Expected a real setup output");
  } finally {
    // Only this run's owned directory. Do not remove an installed application on a failed QA run.
    assert.equal(fs.realpathSync(stage), stage);
    assert.equal(path.dirname(stage), release);
    assert(/^setup-stage-[a-zA-Z0-9]+$/.test(path.basename(stage)));
    if (!qa || !fs.existsSync(path.join(stage, "installed-probe"))) {
      fs.rmSync(stage, { recursive: true, maxRetries: 8, retryDelay: 400 });
    }
  }
}
main().catch(error => { console.error(String(error.message).slice(0, 350)); process.exitCode = 1; });
