import type { LocalState, VaultDoc } from "./types";

/** Leave the sixth shortcut slot free for a recently selected filter. */
export const MAX_COLLECTION_PINS = 5;

export function activePins(ids: readonly string[] | undefined, rows: VaultDoc["collections"]): string[] {
  if (!ids?.length || !rows?.length) return [];
  const live = new Set(rows.filter(c => !c.deletedAt).map(c => c.id));
  return Array.from(new Set(ids)).filter(id => live.has(id));
}

/** Per-device order. Never copy the names or criteria to another storage area. */
export function withPin(local: LocalState, doc: VaultDoc, id: string, pinned: boolean): LocalState {
  const ids = activePins(local.collectionPins, doc.collections);
  if (pinned) {
    if (!doc.collections?.some(c => c.id === id && !c.deletedAt)) throw new Error("Подборка удалена");
    if (!ids.includes(id)) ids.unshift(id);
    if (ids.length > MAX_COLLECTION_PINS) throw new Error("Сначала открепите одну из подборок");
  } else {
    const index = ids.indexOf(id);
    if (index >= 0) ids.splice(index, 1);
  }
  if ((local.collectionPins?.length ?? 0) === ids.length && ids.every((v, i) => v === local.collectionPins?.[i])) return local;
  const next = { ...local };
  if (ids.length) next.collectionPins = ids;
  else delete next.collectionPins;
  return next;
}
