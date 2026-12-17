"use strict";
const { spawn } = require("node:child_process");
const { strict: assert } = require("node:assert");
const { once } = require("node:events");
const fs = require("node:fs");
const path = require("node:path");
const electron = require("electron");
const repo = path.resolve(__dirname, "../..");

module.exports = async function player({ dir, scenario, token, port, certHash, iconPort = 0, expectedRevision, dav }) {
  assert(/^pandora-(ui|android)-[A-Za-z0-9]+$/.test(path.basename(dir)));
  const profile = {
    primary: "desktop", legacy: "phone", reopen: "desktop",
    "compat-upgrade": "compat", "compat-reopen": "compat",
    "legacy-local": "legacy", "fresh-restore": "recovery", "missing-restore": "recovery",
    "desktop-offline": "desktop", "phone-offline": "phone", "desktop-publish": "desktop",
    "phone-resolve": "phone", "desktop-converged": "desktop",
    "android-join": "desktop", "android-read": "desktop",
  };
  assert(Object.hasOwn(profile, scenario));
  assert.equal(scenario.startsWith("android-"), path.basename(dir).startsWith("pandora-android-"));
  fs.mkdirSync(path.join(repo, "release", "qa", "ui"), { recursive: true });
  const root = path.join(dir, profile[scenario] + "-fixture");
  fs.mkdirSync(root, { recursive: true });
  for (const name of ["profile", "session", "cache", "logs", "temp", "exports", "home", "roaming", "local"]) {
    fs.mkdirSync(path.join(root, name), { recursive: true });
  }
  if (scenario === "compat-upgrade") {
    const source = path.join(repo, "android/app/src/androidTest/assets/pandora-1980b96.synthetic.json");
    const data = JSON.parse(fs.readFileSync(source, "utf8"));
    const digest = require("node:crypto").createHash("sha256").update(JSON.stringify(data)).digest("hex");
    assert.equal(digest, "8fe53b4212917b178a2d178812f8961d36c94192fc571845879b9015b2996a8d");
    assert.equal(path.basename(root), "compat-fixture");
    fs.writeFileSync(path.join(root, "profile", "vault.pdv"), JSON.stringify(data.local), { mode: 0o600, flag: "wx" });
  }
  fs.writeFileSync(path.join(root, "test.log"), "");
  if (dav) {
    assert(scenario === "android-read" && Number.isSafeInteger(dav.port) && dav.port > 1024 && dav.port < 65536);
    assert(/^[a-f0-9]{40}$/.test(dav.secret));
  }
  const config = { scenario, token, port, certHash, iconPort, expectedRevision, dav };
  fs.writeFileSync(path.join(root, "fixture.json"), JSON.stringify(config), { mode: 0o600 });
  const isolated = {
    ...process.env,
    HOME: path.join(root, "home"), USERPROFILE: path.join(root, "home"),
    APPDATA: path.join(root, "roaming"), LOCALAPPDATA: path.join(root, "local"),
    XDG_CONFIG_HOME: path.join(root, "roaming"), XDG_CACHE_HOME: path.join(root, "cache"),
    TEMP: path.join(root, "temp"), TMP: path.join(root, "temp"), TMPDIR: path.join(root, "temp"),
    PANDORA_UI_TEMP: root,
  };
  for (const name of Object.keys(isolated)) {
    if (/^ELECTRON_|^NODE_OPTIONS$|^NODE_EXTRA_CA_CERTS$|^NODE_TLS_REJECT_UNAUTHORIZED$/.test(name)) delete isolated[name];
  }
  const proc = spawn(electron, [
    "--disable-features=Translate",
    "--user-data-dir=" + path.join(root, "profile"), "--disable-background-networking", "--disable-sync",
    "--disable-component-update", "--no-first-run", path.join(__dirname, "electron-ui.cjs"),
  ], { cwd: repo, env: isolated, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  const summary = [];
  proc.stdout.on("data", chunk => {
    for (const line of chunk.toString().split(/\r?\n/)) {
      if (/^(PANDORA-UI|PANDORA-FAIL) /.test(line)) { summary.push(line); console.log(line); }
    }
  });
  proc.stderr.on("data", chunk => {
    // Log first-party test stage and startup issues only. No credentials or renderer data.
    for (const line of chunk.toString().split(/\r?\n/)) {
      if (/^PANDORA-FAIL |Cannot find module|SyntaxError|ReferenceError|FATAL:/.test(line))
        console.error(line.slice(0, 250));
    }
  });
  const timer = setTimeout(() => proc.kill(), 150_000);
  try {
    const [code] = await once(proc, "exit");
    const records = fs.existsSync(path.join(root, "test.log")) ? fs.readFileSync(path.join(root, "test.log"), "utf8").trim().split("\n") : [];
    for (const line of records) if (!summary.includes(line)) { summary.push(line); console.log(line); }
    assert.equal(code, 0, "Electron scenario failed: " + scenario);
    assert(summary.some(line => line === "PANDORA-UI PASS " + scenario), "Missing scenario completion");
    const vault = fs.readFileSync(path.join(root, "profile", "vault.pdv"), "utf8");
    assert.equal(JSON.parse(vault).kind, "local");
    assert(!["Synthetic-Only", "Synthetic only", "v1-Complex", "old-v1-sample"].some(marker => vault.includes(marker)));
  } finally { clearTimeout(timer); }
};
