"use strict";

const RELEASE_API = "https://api.github.com/repos/whoisyonaa/pandora/releases/latest";

function canRemoveKoofrCanary(url, headers, body) {
  if (url.origin !== "https://app.koofr.net" || url.search || url.hash || body !== undefined) return false;
  const match = /^\/dav\/Koofr\/([^/]+)\/pandora-sync-check-[0-9a-f]{32}\.tmp$/.exec(url.pathname);
  try {
    if (!match || match[1].includes("+")) return false;
    const folder = decodeURIComponent(match[1]);
    const h = {};
    for (const [name, value] of Object.entries(headers)) {
      const key = name.toLowerCase();
      if (!["authorization", "if-match", "cache-control", "pragma"].includes(key) || Object.hasOwn(h, key)) return false;
      h[key] = value;
    }
    return folder === folder.normalize("NFC") && folder === folder.trim() &&
      /^[\p{L}\p{M}\p{N}_-][\p{L}\p{M}\p{N} _-]{0,59}$/u.test(folder) &&
      typeof h["if-match"] === "string" && /^"[\x21\x23-\x7e]{1,496}"$/.test(h["if-match"]) &&
      typeof h.authorization === "string" && /^Basic [A-Za-z0-9+/=]+$/.test(h.authorization);
  } catch { return false; }
}

module.exports = { RELEASE_API, canRemoveKoofrCanary };
