"use strict";
/** An NSIS sibling with a throwaway GUID and no shortcuts installs the same executable and ASAR bytes. */
const assert = require("node:assert/strict");
const { spawn, spawnSync } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { performance } = require("node:perf_hooks");
const { once } = require("node:events");
const { getCurrentFuseWire } = require("@electron/fuses");
const asar = require("@electron/asar");
const { previewSources } = require("./preview-sources.cjs");

async function digest(file) {
  assert.equal(fs.realpathSync(file), file);
  const sha = crypto.createHash("sha256");
  for await (const data of fs.createReadStream(file)) sha.update(data);
  return sha.digest("hex");
}
function childEnv() {
  const env = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (/^(PATH|PATHEXT|SYSTEMROOT|SYSTEMDRIVE|COMSPEC|PROCESSOR_ARCHITECTURE|PROGRAMFILES(?:\(X86\))?|PROGRAMDATA|OS|USERNAME|LANG|WINDIR)$/i.test(name))
      env[name] = value;
  }
  return env;
}
async function run(exe, args, cwd, env, time = 90_000) {
  assert.equal(fs.realpathSync(exe), exe);
  const child = spawn(exe, args, { cwd, env, windowsHide: true, stdio: "ignore" });
  const watchdog = setTimeout(() => child.kill(), time);
  try {
    const [code] = await once(child, "exit");
    assert.equal(code, 0, path.basename(exe) + " failed (" + code + ")");
  } finally { clearTimeout(watchdog); }
}
async function startup(exe, name, version, parent) {
  const base = fs.mkdtempSync(path.join(parent, "pandora-setup-start-"));
  const env = childEnv();
  for (const folder of ["HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "TEMP"]) {
    env[folder] = path.join(base, folder);
    fs.mkdirSync(env[folder]);
  }
  env.TMP = env.TMPDIR = env.TEMP;
  let duration;
  try {
    const now = performance.now();
    await run(exe, [name === "Pandora Preview" ? "--pandora-preview-check" : "--pandora-package-check",
      "--user-data-dir=" + path.join(base, "startup"), "--disable-background-networking", "--no-first-run"], base, env, 45_000);
    duration = Math.round(performance.now() - now);
    const collected = fs.readdirSync(env.TEMP).filter(n => /^pandora-clean-check-[a-zA-Z0-9]+$/.test(n));
    assert.equal(collected.length, 1);
    const result = JSON.parse(fs.readFileSync(path.join(env.TEMP, collected[0], "ready.json"), "utf8"));
    assert.deepEqual(result, { version, name, electron: require("../node_modules/electron/package.json").version,
      isolated: true, packaged: true });
    return duration;
  } finally {
    assert.equal(fs.realpathSync(base), base);
    assert.equal(path.dirname(base), parent);
    assert(/^pandora-setup-start-[a-zA-Z0-9]+$/.test(path.basename(base)));
    fs.rmSync(base, { recursive: true, maxRetries: 10, retryDelay: 400 });
  }
}
async function verifyUnpacked(root, version, boot = true) {
  const dir = path.join(root, "release/update/win-unpacked");
  assert.equal(fs.realpathSync(dir), dir);
  const main = path.join(dir, "Pandora.exe");
  const fuses = await getCurrentFuseWire(main);
  assert.equal(fuses.version, "1");
  assert.deepEqual([0, 1, 2, 3, 4, 5].map(i => String.fromCharCode(fuses[i])), ["0", "1", "0", "0", "1", "1"]);
  const archive = path.join(dir, "resources/app.asar");
  const pkg = JSON.parse(asar.extractFile(archive, "package.json"));
  assert.equal(pkg.name, "pandora"); assert.equal(pkg.productName, "Pandora"); assert.equal(pkg.version, version);
  assert.equal(pkg.pandoraPreview, undefined);
  const list = new Set(asar.listPackage(archive).map(name => name.replaceAll("\\", "/")));
  assert([...list].every(n => /^\/(?:dist(?:\/|$)|electron(?:\/|$)|package\.json$)/.test(n)));
  for (const name of previewSources(root)) {
    assert(list.has("/" + name) && asar.extractFile(archive, name.replaceAll("/", path.sep)).equals(fs.readFileSync(path.join(root, name))));
  }
  if (boot) console.log("PASS unpacked retail startup (ms):", await startup(main, "Pandora", version, fs.realpathSync(os.tmpdir())));
  console.log("PASS production identity, sandbox fuses and exact sources");
  return { exe: await digest(main), asar: await digest(archive) };
}
async function verifyIsolatedSetup(root, stage, version) {
  assert.equal(fs.realpathSync(stage), stage);
  assert.equal(path.dirname(stage), path.join(root, "release"));
  assert(/^setup-stage-[a-zA-Z0-9]+$/.test(path.basename(stage)));
  assert(!/[\s"%]/.test(stage), "Use a whitespace-free checkout for the automated NSIS /D test");
  const install = path.join(stage, "installed-probe");
  const setup = path.join(stage, "probe/Pandora-Isolated-Setup-Test.exe");
  assert(!fs.existsSync(install));
  const guid = "ee9ebc3b-26c1-4c60-b9fb-38836773c4b5";
  const setupKey = "HKCU\\Software\\" + guid;
  const uninstallKey = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\" + guid;
  function ownRegistry(key, values = []) {
    const reg = path.join(process.env.SystemRoot, "System32/reg.exe");
    const result = spawnSync(reg, ["query", key, ...values, "/reg:64"],
      { windowsHide: true, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    if (result.error) throw result.error;
    return result.status === 0 ? result.stdout : null;
  }
  assert(ownRegistry(setupKey) === null && ownRegistry(uninstallKey) === null,
    "An isolated test registration already exists");
  const temp = path.join(stage, "qa-temp");
  fs.mkdirSync(temp);
  const env = childEnv();
  env.TEMP = env.TMP = temp;
  console.log("QA: distinct NSIS GUID, no shortcuts, no elevation, no post-install launch; install path is owned by this run.");
  await run(setup, ["/S", "/D=" + install], stage, env);
  assert.equal(fs.realpathSync(install), install);
  assert(ownRegistry(setupKey, ["/v", "InstallLocation"])?.includes(install) && ownRegistry(uninstallKey),
    "Expected the distinct, isolated NSIS registration");
  const key = path.join(install, "PandoraSetupQaProbe.exe"), archive = path.join(install, "resources/app.asar");
  const expected = await verifyUnpacked(root, version, false);
  assert.equal(await digest(key), expected.exe);
  assert.equal(await digest(archive), expected.asar);
  const timings = [];
  for (let i = 0; i < 3; i++) timings.push(await startup(key, "Pandora", version, stage));
  console.log("PASS installed Pandora executable (ms):", timings.join(", "));
  const registered = fs.readdirSync(install).filter(n => /^Uninstall .*\.exe$/i.test(n));
  assert.equal(registered.length, 1, "Missing isolated uninstaller");
  const uninstaller = path.join(stage, "uninstall-probe.exe");
  fs.copyFileSync(path.join(install, registered[0]), uninstaller, fs.constants.COPYFILE_EXCL);
  await run(uninstaller, ["/S", "_?=" + install], stage, env);
  assert(!fs.existsSync(key) && !fs.existsSync(archive), "Uninstall left the installed application behind");
  assert(ownRegistry(setupKey) === null && ownRegistry(uninstallKey) === null, "Isolated registration was not removed");
  if (fs.existsSync(install)) {
    assert.deepEqual(fs.readdirSync(install), []);
    fs.rmdirSync(install);
  }
  // Comparison uses the previously sealed Preview, never a user profile.
  const portable = path.join(root, "release/preview/Pandora-Preview-" + version + ".exe");
  if (fs.existsSync(portable)) {
    const old = [];
    for (let i = 0; i < 3; i++) old.push(await startup(portable, "Pandora Preview", version, stage));
    console.log("PASS portable baseline (ms):", old.join(", "));
  }
  console.log("PASS isolated NSIS install/start/uninstall using exact production executable and ASAR bytes.",
    JSON.stringify(expected));
}
module.exports = { verifyIsolatedSetup, verifyUnpacked };
if (require.main === module) verifyUnpacked(fs.realpathSync(path.join(__dirname, "..")), require("../package.json").version)
  .then(value => console.log(JSON.stringify(value)))
  .catch(error => { console.error(String(error.message).slice(0, 300)); process.exitCode = 1; });
