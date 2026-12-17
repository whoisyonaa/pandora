import { parseEnvelope, unlockEnvelope } from "./crypto";
import { parseDoc, parseLocal } from "./schema";
import type { AutofillBinding, Entry, LocalState } from "./types";

export type AutofillTarget = Pick<AutofillBinding, "packageName" | "signer"> & { label: string };
export type AutofillAccount = Pick<Entry, "id" | "title" | "username" | "password" | "createdAt">;
export const isLogin = (e: Entry) => !e.deletedAt && e.type === "login" && !!e.password;

export function pairAccount(local: LocalState, target: AutofillTarget, entryId: string): LocalState {
  const bindings = local.autofill ?? [];
  if (bindings.some((b) => b.packageName === target.packageName && b.signer !== target.signer)) {
    throw new Error("Подпись приложения изменилась. Проверьте источник установки. Старая связь не заменена");
  }
  if (bindings.some((b) => b.packageName === target.packageName && b.entryId === entryId)) return local;
  const { packageName, signer } = target;
  return { ...local, autofill: [...bindings, { packageName, signer, entryId }] };
}

export function unpairAccount(local: LocalState, binding: AutofillBinding): LocalState {
  const autofill = (local.autofill ?? []).filter((b) => b.packageName !== binding.packageName ||
    b.signer !== binding.signer || b.entryId !== binding.entryId);
  return { ...local, autofill };
}

/** A fresh password check per OS request; no store session, clipboard, network, or startup side effects. */
export async function unlockAccounts(text: string, password: string, target: AutofillTarget): Promise<AutofillAccount[]> {
  const envelope = parseEnvelope(text);
  if (envelope.kind !== "local") throw new Error("Нужен локальный файл Pandora");
  const opened = await unlockEnvelope(envelope, password);
  try {
    const payload = opened.payload as { local?: unknown; doc?: unknown };
    const local = parseLocal(payload?.local);
    const samePackage = (local.autofill ?? []).filter((binding) => binding.packageName === target.packageName);
    if (samePackage.some((binding) => binding.signer !== target.signer)) {
      throw new Error("Подпись приложения изменилась. Автозаполнение отключено для этого приложения");
    }
    const allowed = new Set(samePackage.map((binding) => binding.entryId));
    const doc = parseDoc(payload?.doc);
    return doc.entries.filter((e) => allowed.has(e.id) && isLogin(e))
      // Creation time is display-only in Pandora when two authorized rows
      // look alike. The system receives only the chosen username and password.
      .map(({ id, title, username, password, createdAt }) => ({ id, title, username, password, createdAt }));
  } finally {
    opened.key.destroy();
  }
}
