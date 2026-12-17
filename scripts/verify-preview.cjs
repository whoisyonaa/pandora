"use strict";
/** Actual packaged executable + embedded ASAR + runtime fuses. Only clean Preview profiles. */
const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");
const crypto = require("node:crypto");
const { once } = require("node:events");
const { spawn } = require("node:child_process");
const assert = require("node:assert/strict");
const asar = require("@electron/asar");
const { previewSources } = require("./preview-sources.cjs");
const { getCurrentFuseWire } = require("@electron/fuses");
const root = fs.realpathSync(path.resolve(__dirname, ".."));
const pkg = require("../package.json");
const release = path.join(root, "release/preview");
const unpacked = path.join(release, "win-unpacked");
const appFile = path.join(unpacked, "Pandora-Preview.exe");
const portable = path.join(release, "Pandora-Preview-" + pkg.version + ".exe");
const archive = path.join(unpacked, "resources/app.asar");

function checkPe(file) {
  assert.equal(fs.realpathSync(file), file);
  const header = Buffer.alloc(4096);
  const fd = fs.openSync(file, "r");
  try {
    assert.equal(fs.readSync(fd, header), header.length);
    assert.equal(header.toString("ascii", 0, 2), "MZ");
    const pe = header.readUInt32LE(60);
    assert.equal(header.readUInt32LE(pe), 0x4550);
    return header.readUInt16LE(pe + 4);
  } finally { fs.closeSync(fd); }
}

async function digest(file) {
  const h = crypto.createHash("sha256");
  for await (const bytes of fs.createReadStream(file)) h.update(bytes);
  return h.digest("hex");
}

async function launch(file) {
  const local = fs.realpathSync(os.tmpdir());
  const base = fs.mkdtempSync(path.join(local, "pandora-package-"));
  const env = {};
  for (const key of Object.keys(process.env)) {
    if (/^(PATH|PATHEXT|SystemRoot|SystemDrive|COMSPEC|ProgramFiles(?:\(x86\))?|PROGRAMDATA|WINDIR|OS|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS|USERNAME|LANG)$/i.test(key)) env[key] = process.env[key];
  }
  for (const key of ["APPDATA", "LOCALAPPDATA", "USERPROFILE", "TEMP"]) {
    env[key] = path.join(base, key);
    fs.mkdirSync(env[key]);
  }
  env.HOME = env.USERPROFILE;
  env.TMP = env.TMPDIR = env.TEMP;
  const child = spawn(file, [
    "--pandora-preview-check", "--user-data-dir=" + path.join(base, "startup"),
    "--disable-background-networking", "--disable-sync", "--no-first-run",
  ], { cwd: base, windowsHide: true, stdio: "ignore", env });
  const timeout = setTimeout(() => child.kill(), 100000);
  try {
    const [code] = await once(child, "exit");
    assert.equal(code, 0, "Startup failed for " + path.basename(file));
    const dirs = fs.readdirSync(env.TEMP).filter(n => /^pandora-clean-check-[a-zA-Z0-9]+$/.test(n));
    assert.equal(dirs.length, 1, "Expected a fresh check profile: " + path.basename(file));
    const result = JSON.parse(fs.readFileSync(path.join(env.TEMP, dirs[0], "ready.json"), "utf8"));
    assert.deepEqual(result, { version: pkg.version, name: "Pandora Preview",
      electron: require("../node_modules/electron/package.json").version, isolated: true, packaged: true });
    console.log("PASS hidden clean startup:", path.basename(file), result.version, "Electron", result.electron);
  } finally {
    clearTimeout(timeout);
    assert.equal(fs.realpathSync(base), base);
    assert.equal(path.dirname(base), local);
    assert(/^pandora-package-[a-zA-Z0-9]+$/.test(path.basename(base)));
    fs.rmSync(base, { recursive: true, maxRetries: 10, retryDelay: 400 });
  }
}

async function main() {
  assert.equal(process.platform, "win32");
  assert.equal(checkPe(appFile), 0x8664);
  assert([0x14c, 0x8664].includes(checkPe(portable)));
  const metadata = JSON.parse(asar.extractFile(archive, "package.json"));
  assert.equal(metadata.productName, "Pandora Preview");
  assert.equal(metadata.name, "pandora-preview");
  assert.equal(metadata.pandoraPreview, true);
  assert.equal(metadata.main, pkg.main);
  assert.equal(metadata.version, pkg.version);
  const payload = asar.listPackage(archive).map(name => name.replaceAll("\\", "/"));
  assert(payload.every(name => /^\/(?:dist(?:\/|$)|electron(?:\/|$)|package\.json$)/.test(name)));
  assert(!fs.existsSync(archive + ".unpacked"));
  const expectedFiles = new Set(previewSources(root));
  for (const name of payload) {
    const relative = name.slice(1).replaceAll("/", path.sep);
    if (name === "/package.json" || asar.statFile(archive, relative).files) continue;
    assert(expectedFiles.delete(name.slice(1)), "Unexpected package entry: " + name);
    const expected = fs.readFileSync(path.join(root, relative));
    assert(asar.extractFile(archive, relative).equals(expected), "Source mismatch: " + name);
  }
  assert.equal(expectedFiles.size, 0, "Incomplete ASAR payload");
  const fuses = await getCurrentFuseWire(appFile);
  assert.equal(fuses.version, "1");
  assert.deepEqual([0, 1, 2, 3, 4, 5].map(i => String.fromCharCode(fuses[i])), ["0", "1", "0", "0", "1", "1"]);
  console.log("PASS package metadata, PE x64, exact ASAR source bytes, sandbox fuses; no external payload");
  await launch(appFile);
  await launch(portable);
  console.log("SHA256", await digest(portable), path.basename(portable));
}
main().catch(error => { console.error(error.message.slice(0, 230)); process.exitCode = 1; });
