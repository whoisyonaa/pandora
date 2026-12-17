"use strict";
/** Exact npm lock + package checksums; no lifecycle scripts, no custom mirrors, no system installation. */
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const assert = require("node:assert/strict");
const { downloadArtifact } = require("@electron/get");
const { extract } = require("@electron-internal/extract-zip");
const dest = path.resolve(__dirname, "../node_modules/electron");
const { version } = require(path.join(dest, "package.json"));
const checksums = require(path.join(dest, "checksums.json"));
const lock = require("../package-lock.json");

async function main() {
  assert.equal(version, lock.packages["node_modules/electron"].version);
  const { platform, arch } = process;
  assert(["win32","linux"].includes(platform) && arch === "x64", "This preview targets x64");
  for (const key of Object.keys(process.env)) {
    if (/^(?:npm_config_)?electron_(?:mirror|nightly_mirror|custom_dir|custom_filename|custom_version|override_dist_path|use_remote_checksums)$/i.test(key)
        && process.env[key]) throw new Error("Use the official Electron source without overrides");
  }
  const name = "electron-v" + version + "-" + platform + "-" + arch + ".zip";
  const hash = checksums[name];
  assert.match(hash, /^[a-f0-9]{64}$/);
  const archive = process.argv[2] ? path.resolve(process.argv[2]) : await downloadArtifact({
    version, platform, arch, artifactName: "electron", checksums,
    cacheRoot: path.resolve(__dirname, "../release/build-cache/electron"),
  });
  const digest = crypto.createHash("sha256");
  for await (const data of fs.createReadStream(archive)) digest.update(data);
  assert.equal(digest.digest("hex"), hash, "Electron integrity mismatch");
  const binary = platform === "win32" ? "electron.exe" : "electron";
  const target = path.join(dest, "dist");
  if (fs.existsSync(target)) throw new Error("Use a fresh npm ci --ignore-scripts before installing Electron locally");
  await extract(archive, { dir: target });
  assert.equal(fs.readFileSync(path.join(target, "version"), "utf8").trim().replace(/^v/, ""), version);
  assert(fs.existsSync(path.join(target, binary)));
  fs.writeFileSync(path.join(dest, "path.txt"), binary);
  console.log("Verified official " + name + " sha256=" + hash);
}

main().catch((error) => {
  console.error("Electron preparation failed: " + (error.code || error.name) + " " + error.message.slice(0, 190));
  process.exitCode = 1;
});
