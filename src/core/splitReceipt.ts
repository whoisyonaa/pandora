import { createSHA256 } from "hash-wasm";
import type { Entry, SplitPair, SplitReceipt, VaultDoc } from "./types";

// Larger conflict batches still use exact-envelope recovery. Keep local
// metadata bounded even on an import with thousands of duplicate identities.
export const MAX_SPLIT_PAIRS = 128;

/** Hash both exact, schema-normalised rows (including version history, code
 * receipts and branch IDs) and the password wrap. Never store another copy
 * of a secret. The receipt lives in this device's encrypted local state. */
export async function splitReceipt(doc: VaultDoc, wrap: string, pairs: SplitPair[], check: () => void): Promise<SplitReceipt | undefined> {
  if (!pairs.length || pairs.length > MAX_SPLIT_PAIRS) return;
  const ids = new Set(pairs.flat());
  if (ids.size !== 2 * pairs.length || doc.tombstones.some(t => t.kind === "entry" && ids.has(t.id))) return;
  const selected = new Map<string, Entry>();
  for (const entry of doc.entries) if (ids.has(entry.id)) selected.set(entry.id, entry);
  if (selected.size !== ids.size) return;

  const hash = await createSHA256();
  check();
  hash.init().update(JSON.stringify(["pandora-approved-split-v1", wrap, pairs]));
  let n = 0;
  for (const [original, copy] of pairs) {
    hash.update(JSON.stringify([selected.get(original), selected.get(copy)]));
    if (++n % 16 === 0) {
      await new Promise<void>(resolve => setTimeout(resolve, 0));
      check();
    }
  }
  return { pairs, digest:hash.digest("hex") };
}

/** Only after checking the unchanged local source and authenticating the
 * latest envelope. A different remote body is NOT a full acknowledgement:
 * recognise just the exact two halves already present after a lost reply.
 * Leave every other field/row to the ordinary three-way comparison. */
export async function recogniseSplits(source: VaultDoc, remote: VaultDoc, wrap: string, receipt: SplitReceipt,
  check: () => void): Promise<VaultDoc | undefined> {
  const actual = await splitReceipt(remote, wrap, receipt.pairs, check);
  if (!actual || actual.digest !== receipt.digest) return;

  const originals = new Set(receipt.pairs.map(pair => pair[0]));
  const copies = new Set(receipt.pairs.map(pair => pair[1]));
  const approved = new Map<string, Entry>();
  for (const entry of remote.entries) if (originals.has(entry.id)) approved.set(entry.id, entry);
  let count = 0;
  for (const entry of source.entries) {
    if (copies.has(entry.id)) return;
    if (originals.has(entry.id)) count++;
  }
  if (count !== originals.size) return;
  return { ...source, entries:source.entries.map(entry => approved.get(entry.id) ?? entry) };
}
