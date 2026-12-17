"use strict";
const normal = require("./package.json").build;
const path = require("node:path");
const stage = process.env.PANDORA_STAGE;
if (!stage || path.dirname(stage) !== path.resolve(__dirname, "release") || !/^preview-stage-[a-zA-Z0-9]+$/.test(path.basename(stage)))
  throw new Error("Run npm run dist:preview");

/** Safe side-by-side preview. Never claims the installed Pandora product identity or its NSIS GUID. */
module.exports = {
  ...normal,
  electronDist: require("node:path").resolve(__dirname, "node_modules/electron/dist"),
  // In electron-builder 26 setting npmRebuild=false also bypasses beforeBuild and
  // can fall back to a parent dependency tree. Returning false here is the
  // documented "handled externally" signal: no installs, rebuilds or node_modules.
  npmRebuild: true,
  beforeBuild: async () => false,
  afterPack: async (ctx) => {
    const asar = require("@electron/asar");
    const archive = path.join(ctx.appOutDir, "resources", "app.asar");
    const contents = asar.listPackage(archive).map(name => name.replaceAll("\\", "/"));
    if (contents.some(name => !/^\/(?:dist(?:\/|$)|electron(?:\/|$)|package\.json$)/.test(name)))
      throw new Error("Unexpected files in the desktop payload");
    if (!contents.includes("/electron/main.cjs") || !contents.includes("/electron/network-policy.cjs") ||
        !contents.includes("/dist/index.html") || !contents.includes("/dist/pandora-third-party.txt"))
      throw new Error("Incomplete desktop payload");
  },
  electronVersion: require("./node_modules/electron/package.json").version,
  appId: "com.pandora.passwords.preview",
  productName: "Pandora Preview",
  executableName: "Pandora-Preview",
  extraMetadata: { name: "pandora-preview", productName: "Pandora Preview", pandoraPreview: true },
  directories: { ...normal.directories, app: stage, output: "release/preview" },
  win: { ...normal.win, target: ["portable"], artifactName: "Pandora-Preview-${version}.${ext}" },
  portable: { artifactName: "Pandora-Preview-${version}.${ext}" },
  nsis: {
    ...normal.nsis,
    include: "build/preview.nsh",
    guid: "80bdadba-ec42-4d6c-931d-26dabdc961cd", shortcutName: "Pandora Preview", menuCategory: "Pandora Preview",
    uninstallDisplayName: "Pandora Preview", artifactName: "Pandora-Preview-Setup-${version}.${ext}", runAfterFinish: false,
  },
};
