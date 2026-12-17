"use strict";
/** No Gradle task sees a production key. Only a short, pinned signing subprocess reads it. */
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const root = fs.realpathSync(path.join(__dirname, ".."));
const windows = process.platform === "win32";
const pinned = "e35442840de5abb5b09ab2bf4ca2cc837a3a45ce9ca911bfa3852cc3229cf51a";
const sdk = process.env.ANDROID_HOME;
const jdk = process.env.JAVA_HOME;
const args = process.argv.slice(2);
const values = new Map();
for (let i = 0; i < args.length; i++) {
  const option = args[i];
  if (values.has(option)) throw new Error("Repeated release option");
  if (option === "--sign-prepared") values.set(option, true);
  else if ((option === "--historical" || option === "--signing-dir") && args[i + 1] && !args[i + 1].startsWith("--"))
    values.set(option, args[++i]);
  else throw new Error("Use --historical <trusted v0.2.0 APK> --signing-dir <original key folder>");
}
if (!sdk || !jdk || !values.has("--historical") || !values.has("--signing-dir"))
  throw new Error("Supply ANDROID_HOME, JAVA_HOME, --historical and --signing-dir. No automatic key lookup.");

const historical = fs.realpathSync(path.resolve(values.get("--historical")));
const signing = path.resolve(values.get("--signing-dir"));
const python = windows ? "python" : "python3";
const java = path.join(jdk, "bin", windows ? "java.exe" : "java");
const tools = "34.0.0";
const jar = path.join(sdk, "build-tools", tools, "lib", "apksigner.jar");
const unsigned = path.join(root, "android/app/build/outputs/apk/release/app-release-unsigned.apk");
const releaseRoot = path.join(root, "release");
const updates = path.join(releaseRoot, "update");
const version = require("../android/version.json");
assert(/^\d+\.\d+\.\d+$/.test(version.versionName) && Number.isInteger(version.versionCode) && version.versionCode >= 111);
const release = path.join(updates, version.versionName);
const out = path.join(release, "Pandora-Android-" + version.versionName + ".apk");
const tempVerify = path.join(__dirname, "verify-apk.py");
function run(file, cmd, cwd = root) {
  const status = spawnSync(file, cmd, { cwd, stdio: "inherit", windowsHide: true, timeout: 600_000 });
  if (status.error || status.status !== 0) throw new Error("Release command failed: " + path.basename(file));
}
function verify(mode) {
  run(python, ["-I", "-B", tempVerify, "--tools", tools, "--historical", historical, ...(mode ? [mode] : [])]);
}
function fixedBuildWindows(command, cwd) {
  run(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", command], cwd);
}
try {
  if (fs.existsSync(out)) throw new Error("Refusing to replace an existing signed APK");
  // Fail before touching the signing directory or compiling for a bad reference.
  verify();
  if (!values.has("--sign-prepared")) {
    const gradle = ["--no-daemon", "--no-build-cache", "--no-configuration-cache", "--no-scan", "--console=plain",
      "-PprepareUnsignedRelease=true", ":app:assembleRelease", ":app:lintRelease"];
    if (windows) {
      fixedBuildWindows("npm.cmd run cap:sync", root);
      fixedBuildWindows("gradlew.bat " + gradle.join(" "), path.join(root, "android"));
    } else {
      run("npm", ["run", "cap:sync"]);
      run("./gradlew", gradle, path.join(root, "android"));
    }
  }
  verify("--check-prepared");
  const hash = crypto.createHash("sha256").update(fs.readFileSync(unsigned)).digest("hex");
  if (!fs.existsSync(releaseRoot)) fs.mkdirSync(releaseRoot);
  assert.equal(fs.realpathSync(releaseRoot), releaseRoot);
  if (!fs.existsSync(updates)) fs.mkdirSync(updates);
  assert.equal(fs.realpathSync(updates), updates);
  if (!fs.existsSync(release)) fs.mkdirSync(release);
  assert.equal(fs.realpathSync(release), release);
  run(java, ["-XX:+PerfDisableSharedMem", "-XX:-CreateCoredumpOnCrash", "-classpath", jar,
    path.join(__dirname, "SignPandoraRelease.java"), signing, unsigned, out, pinned, hash, version.versionName]);
  verify("--verify-update");
  console.log("Verified release-signed Android update:", out);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
