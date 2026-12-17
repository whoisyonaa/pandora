"use strict";
const { lookup } = require("node:dns/promises");
const { request } = require("node:https");
const { BlockList, isIP } = require("node:net");
const MAX_BYTES = 128 * 1024;

const banned = new BlockList();
for (const [address, mask] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8],
  ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24],
  ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24],
  ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
]) banned.addSubnet(address, mask, "ipv4");
for (const [address, mask] of [["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["3fff::", 20]]) {
  banned.addSubnet(address, mask, "ipv6");
}

function publicAddress({ address, family }) {
  if (family !== isIP(address)) return false;
  if (family === 4) return !banned.check(address, "ipv4");
  return family === 6 && /^[23][0-9a-f]{3}:/i.test(address) && !banned.check(address, "ipv6");
}

function validHost(host) {
  return typeof host === "string" && host.length <= 253 && !isIP(host) && host.includes(".") &&
    !/(?:^|\.)(?:localhost|local|internal|lan|home|corp|private|localdomain|test|invalid|example|onion|arpa|alt)$/.test(host) &&
    host.split(".").every((part) => /^(?!-)[a-z0-9-]{1,63}(?<!-)$/.test(part));
}

function png(bytes) {
  return bytes.length >= 33 && bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex")) &&
    bytes.subarray(12, 16).toString("ascii") === "IHDR" &&
    bytes.readUInt32BE(16) > 0 && bytes.readUInt32BE(16) <= 1024 &&
    bytes.readUInt32BE(20) > 0 && bytes.readUInt32BE(20) <= 1024;
}

function ico(bytes) {
  if (bytes.length < 22 || bytes.readUInt32LE(0) !== 0x00010000) return false;
  const n = bytes.readUInt16LE(4);
  if (!n || n > 64 || bytes.length < 6 + n * 16) return false;
  for (let i = 0; i < n; i++) {
    const p = 6 + 16 * i;
    const len = bytes.readUInt32LE(p + 8), offset = bytes.readUInt32LE(p + 12);
    if (offset < 6 + n * 16 || len < 32 || offset + len > bytes.length) return false;
    const part = bytes.subarray(offset, offset + len);
    if (png(part)) continue;
    if (len < 40 || ![40, 108, 124].includes(part.readUInt32LE(0))) return false;
    const width = part.readInt32LE(4), height = Math.abs(part.readInt32LE(8));
    if (width < 1 || width > 256 || height < 1 || height > 512) return false;
  }
  return true;
}

function identify(bytes, contentType) {
  if (!bytes.length || bytes.length > MAX_BYTES) return null;
  const type = (contentType ?? "").split(";")[0].trim().toLowerCase();
  if (!["image/png", "image/x-icon", "image/vnd.microsoft.icon", "image/ico", "application/octet-stream"].includes(type)) return null;
  const mime = png(bytes) ? "image/png" : ico(bytes) ? "image/x-icon" : null;
  return mime ? "data:" + mime + ";base64," + bytes.toString("base64") : null;
}

async function fetchIcon(host, network = { lookup, request }) {
  if (!validHost(host)) return null;
  const timeout = AbortSignal.timeout(5500);
  try {
    const addresses = await Promise.race([
      network.lookup(host, { all: true, verbatim: true }),
      new Promise((_, reject) => timeout.addEventListener("abort", () => reject(new Error("timeout")), { once: true })),
    ]);
    if (!addresses.length || !addresses.every(publicAddress)) return null;
    const pinned = addresses.find((a) => a.family === 4) || addresses[0];
    return await new Promise((resolve) => {
      // Pin a validated address but keep hostname-based TLS certificate checks. No redirects, proxy, cookies or Referer.
      const req = network.request({
        hostname: host, servername: host, path: "/favicon.ico", method: "GET", port: 443, agent: false,
        signal: timeout, family: pinned.family, rejectUnauthorized: true, minVersion: "TLSv1.2",
        lookup: (_name, _options, cb) => cb(null, pinned.address, pinned.family),
        headers: { Accept: "image/png,image/x-icon,image/vnd.microsoft.icon" },
      }, (res) => {
        if (res.statusCode !== 200 || res.headers["content-encoding"] || Number(res.headers["content-length"] || "0") > MAX_BYTES) {
          res.destroy(); resolve(null); return;
        }
        const chunks = [];
        let size = 0;
        res.on("data", (part) => {
          size += part.length;
          if (size > MAX_BYTES) { resolve(null); res.destroy(); }
          else chunks.push(part);
        });
        res.on("end", () => resolve(res.complete ? identify(Buffer.concat(chunks), res.headers["content-type"]) : null));
        res.on("error", () => resolve(null));
        res.on("aborted", () => resolve(null));
      });
      req.on("error", () => resolve(null));
      req.end();
    });
  } catch { return null; }
}
module.exports = { fetchIcon, identify, publicAddress };
