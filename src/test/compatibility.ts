import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

// Offline, synthetic .test identities only. The original 1980b96 writers
// produced these three artifacts. Do NOT regenerate with the reader under test.
const raw = readFileSync(resolve("android/app/src/androidTest/assets/pandora-1980b96.synthetic.json"), "utf8");
const data: Record<"local" | "sync" | "legacy", unknown> = JSON.parse(raw);
if (createHash("sha256").update(JSON.stringify(data)).digest("hex") !==
    "8fe53b4212917b178a2d178812f8961d36c94192fc571845879b9015b2996a8d") {
  throw new Error("Original-format QA fixtures changed");
}

export const previousMaster = "  Synthetic only • café 7410  ";
export const previousEntryPassword = "  v1-Complex-QA 🔐 e\u0301  ";
export const oldArchive = (kind: keyof typeof data) => JSON.stringify(data[kind]);
