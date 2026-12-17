/**
 * Generate Android VectorDrawables from ONE reviewed production logo. No tracing,
 * sampling, external assets or palette changes. Run --check in CI.
 */
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
const root = fs.realpathSync(path.resolve(fileURLToPath(new URL(".", import.meta.url)), ".."));
const source = path.join(root, "public/pandora-mark.svg");
const svg = fs.readFileSync(source, "utf8").replaceAll("\r\n", "\n");
assert.equal(crypto.createHash("sha256").update(svg).digest("hex"),
  "5f4ab844501df2af459a6e21481b4448c7a1febf5dde9c58c472aed0b6115e76",
  "The logo changed; confirm the historical geometry before regenerating");
assert(svg.includes('viewBox="270 270 460 460"'));
const shape = [...svg.matchAll(/<path fill="#fff" d="([a-zA-Z0-9,.\s-]+)"\s*\/>/g)].map(m => m[1]);
assert.equal(shape.length, 4, "Expected the original four paths");
const square = "M218,56H782Q944,56 944,218V782Q944,944 782,944H218Q56,944 56,782V218Q56,56 218,56Z";
const circle = "M500,56A444,444 0,1 1,500 944A444,444 0,1 1,500 56Z";
const banner = "<!-- Generated from public/pandora-mark.svg by scripts/android-brand.mjs. -->";
const xml = "http://schemas.android.com/apk/res/android";
const cases = [
  ["drawable/ic_launcher_foreground.xml", 108, "1.20", ""],
  ["drawable/ic_launcher_monochrome.xml", 108, "1.20", ""],
  ["drawable/pandora_splash_mark.xml", 288, "1.25", ""],
  ["mipmap-anydpi/ic_launcher.xml", 48, "1.33", square],
  ["mipmap-anydpi/ic_launcher_round.xml", 48, "1.33", circle],
];
const output = new Map();
for (const [name, size, scale, tile] of cases) {
  const lines = [
    '<?xml version="1.0" encoding="utf-8"?>', banner,
    '<vector xmlns:android="' + xml + '"',
    '    android:width="' + size + 'dp" android:height="' + size + 'dp"',
    '    android:viewportWidth="1000" android:viewportHeight="1000">',
  ];
  if (tile) lines.push('    <path android:fillColor="#FF0C0C0D" android:pathData="' + tile + '" />');
  lines.push('    <group android:pivotX="500" android:pivotY="500" android:scaleX="' + scale + '" android:scaleY="' + scale + '">');
  for (const d of shape) lines.push('        <path android:fillColor="#FFFFFFFF" android:pathData="' + d + '" />');
  lines.push("    </group>", "</vector>", "");
  output.set(name, lines.join("\n"));
}
for (const api of [26, 33]) {
  for (const suffix of ["", "_round"]) {
    const lines = [
      '<?xml version="1.0" encoding="utf-8"?>', banner,
      '<adaptive-icon xmlns:android="' + xml + '">',
      '    <background android:drawable="@color/ic_launcher_background" />',
      '    <foreground android:drawable="@drawable/ic_launcher_foreground" />',
    ];
    if (api >= 33) lines.push('    <monochrome android:drawable="@drawable/ic_launcher_monochrome" />');
    lines.push("</adaptive-icon>", "");
    output.set("mipmap-anydpi-v" + api + "/ic_launcher" + suffix + ".xml", lines.join("\n"));
  }
}
const res = path.join(root, "android/app/src/main/res");
assert.equal(fs.realpathSync(res), res);
const args = process.argv.slice(2);
assert(args.length === 1 && ["--check", "--write"].includes(args[0]), "Set --check or --write");
const write = args[0] === "--write";
for (const [relative, body] of output) {
  const file = path.join(res, relative);
  if (write) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    assert.equal(fs.realpathSync(path.dirname(file)), path.dirname(file));
    if (fs.existsSync(file)) assert(fs.lstatSync(file).isFile() && fs.realpathSync(file) === file);
    fs.writeFileSync(file, body, "utf8");
  }
  assert.equal(fs.realpathSync(file), file);
  assert.equal(fs.readFileSync(file, "utf8").replaceAll("\r\n", "\n"), body, "Stale Pandora vectors: " + relative);
}
const bounds = { w: 379, h: 321 }; // conservative bound of all four reviewed source paths around (500, 500)
const radius = Math.hypot((bounds.w / 2 + 1) * .108 * 1.2, (bounds.h / 2 + 1) * .108 * 1.2);
const splashRadius = Math.hypot((bounds.w / 2 + 1) * .288 * 1.25, (bounds.h / 2 + 1) * .288 * 1.25);
assert(radius < 33 && splashRadius < 96, "The complete logo must fit within both circular safety masks");
console.log("PASS exact Pandora paths:", output.size, "Android resources; maximum estimated adaptive/splash radii",
  radius.toFixed(2), splashRadius.toFixed(2), "dp.");
