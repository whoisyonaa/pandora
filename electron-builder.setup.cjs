"use strict";
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const pkg = require("./package.json");
const release = path.join(__dirname, "release");
const stage = process.env.PANDORA_STAGE;
if (!stage || path.dirname(stage) !== release || !/^setup-stage-[a-zA-Z0-9]+$/.test(path.basename(stage))
    || fs.realpathSync(stage) !== stage) throw new Error("Run scripts/setup-builder.cjs");

const qa = process.env.PANDORA_SETUP_QA === "1";
const normal = pkg.build;
const name = qa ? "Pandora Setup QA 1.1" : "Pandora";
const executable = qa ? "PandoraSetupQaProbe" : "Pandora";
const win = path.join(__dirname, "node_modules/electron/dist");
module.exports = {
  ...normal,
  electronDist: win,
  electronVersion: require("./node_modules/electron/package.json").version,
  npmRebuild: true,
  beforeBuild: async () => false,
  afterPack: async (ctx) => {
    const asar = require("@electron/asar");
    const archive = path.join(ctx.appOutDir, "resources", "app.asar");
    const paths = asar.listPackage(archive).map(name => name.replaceAll("\\", "/"));
    assert(paths.every(name => /^\/(?:dist(?:\/|$)|electron(?:\/|$)|package\.json$)/.test(name)));
    assert(paths.includes("/electron/main.cjs") && paths.includes("/electron/network-policy.cjs") &&
      paths.includes("/dist/index.html") && paths.includes("/dist/pandora-third-party.txt"));
    const p = JSON.parse(asar.extractFile(archive, "package.json"));
    assert(p.name === "pandora" && p.productName === "Pandora" && p.pandoraPreview === undefined);
  },
  appId: qa ? "com.pandora.passwords.setupqa" : normal.appId,
  productName: name,
  executableName: executable,
  directories: { ...normal.directories, app: stage, output: qa ? path.join(stage, "probe") : "release/update" },
  win: { ...normal.win, executableName: executable, target: ["nsis"] },
  nsis: {
    ...normal.nsis,
    // Use normal upgrade/uninstall handling; do not delete uninstall keys in .onInit.
    include: "build/setup.nsh",
    ...(qa ? {
      guid: "ee9ebc3b-26c1-4c60-b9fb-38836773c4b5",
      shortcutName: name, uninstallDisplayName: name, createDesktopShortcut: false, createStartMenuShortcut: false,
      allowElevation: false, runAfterFinish: false, displayLanguageSelector: false,
      artifactName: "Pandora-Isolated-Setup-Test.exe",
    } : {}),
  },
};
