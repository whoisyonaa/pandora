"use strict";
/** Single allowlist for platform-independent builds, packaging and ASAR verification. */
const path = require("node:path");
const fs = require("node:fs");
const assert = require("node:assert/strict");

function previewSources(root) {
  const sources = ["main.cjs", "preload.cjs", "favicon.cjs", "legacy-bridge.html", "network-policy.cjs"].map(name => "electron/" + name);
  const dist = path.join(root, "dist");
  assert.equal(fs.realpathSync(dist), dist);
  for (const f of fs.readdirSync(dist, { recursive: true })) {
    const name = f.replaceAll("\\", "/");
    if (name === "assets") continue;
    assert(/^(?:(?:index|compatibility)\.html|pandoralogo\.(?:png|svg)|pandora-mark\.svg|pandora-third-party\.txt|assets\/[a-zA-Z0-9._-]+\.(?:js|css|woff2|svg|png|wasm))$/.test(name),
      "Unknown output file " + name);
    sources.push("dist/" + name);
  }
  for (const required of ["index.html", "compatibility.html", "pandoralogo.png", "pandora-mark.svg", "pandora-third-party.txt"]) {
    assert(sources.includes("dist/" + required), "Missing preview asset: " + required);
  }
  for (const relative of sources) {
    const native = path.join(root, relative);
    assert.equal(fs.realpathSync(native), native);
    const stat = fs.lstatSync(native);
    assert(stat.isFile() && stat.size > 0, "Not a regular, nonempty source: " + relative);
    if (relative.startsWith("dist/") && /\.(?:html|js|css)$/.test(relative)) {
      const value = fs.readFileSync(native, "utf8");
      assert(!/sourceMappingURL|Pandora KDF diagnostic|FixtureTls|Synthetic-Only|Synthetic only|pandora-1980b96|v[01]-Complex-QA|Orion 1\.0 QA|pandoraIsolated|Fiction Only|pandoraCert|__tests__/.test(value),
        "Build contains test-only data: " + relative);
    }
  }
  const index = fs.readFileSync(path.join(dist, "index.html"), "utf8");
  assert(index.includes("worker-src 'self'\""), "Only local worker scripts may run");
  const workers = sources.filter(v => /^dist\/assets\/vault-kdf[.]worker-[a-zA-Z0-9_-]+[.]js$/.test(v));
  assert.equal(workers.length, 1, "Missing or duplicate password derivation worker");
  assert(sources.some(v => /^dist\/assets\/bootstrap-.+[.]js$/.test(v) &&
    fs.readFileSync(path.join(root, v), "utf8").includes(path.basename(workers[0]))), "Unreferenced derivation worker");
  assert(index.includes("connect-src 'self';") && index.includes('name="referrer" content="no-referrer"'),
    "Renderer network boundaries changed");
  const links = [...index.matchAll(/(?:src|href)="([^"]+)"/g)].map(m => m[1]);
  assert(links.some(x => x.endsWith(".js")) && links.some(x => x.endsWith(".css")), "Missing renderer entrypoint");
  for (const link of links) assert(link.startsWith("./") && sources.includes("dist/" + link.slice(2)), "Missing or external asset");
  return sources.sort();
}
module.exports = { previewSources };
if (require.main === module) {
  const files = previewSources(fs.realpathSync(path.resolve(__dirname, "..")));
  console.log("PASS preview inputs: " + files.length + " local assets, no source maps or testing fixtures.");
}
