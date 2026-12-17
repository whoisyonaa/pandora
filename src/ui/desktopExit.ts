import { reviewedCopy } from "../content/reviewedCopy";
import { flushSaves, hasPendingSave, toast, useStore } from "../app/store";
import { platform } from "../platform";
import { ask, dialogOpen } from "./dialogs";
import { confirmDiscard, hasDirtyEntry } from "./vault/EntryEditor";

/**
 * Native window controls and Alt+F4 bypass the renderer's navigation handlers.
 * Electron cancels beforeunload synchronously; only a resolved request may
 * initiate a second close. A new edit, lock or changed write invalidates it.
 */
export function guardDesktopExit() {
  const host = platform();
  if (host.kind !== "electron") return;
  let active = true, resolving = false, revision = 0;
  let approved: number | undefined;
  let expiry: ReturnType<typeof setTimeout> | undefined;
  const observe = useStore.subscribe((state, previous) => {
    if (state.phase !== previous.phase || state.session !== previous.session ||
        state.editing !== previous.editing || state.saveError !== previous.saveError) revision++;
  });

  async function resolveClose(request: number, failed: boolean) {
    if (dialogOpen()) return;
    if (failed) {
      const ok = await ask({ title: "Изменения не записаны", body: reviewedCopy.exitUnsaved,
        confirm: "Выйти без сохранения", cancel: "Остаться", danger: true });
      if (ok === null) return;
    } else {
      if (!(await confirmDiscard())) return;
      try { await flushSaves(); } catch { return; } // the store exposes the failure and a retry
    }
    if (!active || revision !== request || dialogOpen() || hasPendingSave()) return;
    approved = request;
    clearTimeout(expiry);
    expiry = setTimeout(() => { approved = undefined; }, 1_500);
    host.exitApp();
  }

  function guard(event: BeforeUnloadEvent) {
    const permission = approved;
    approved = undefined;
    const writing = hasPendingSave();
    const failed = !!useStore.getState().saveError && !!useStore.getState().session;
    if (!writing && (permission === revision || (!failed && !hasDirtyEntry()))) return;
    event.preventDefault();
    event.returnValue = false;
    if (resolving) return;
    resolving = true;
    void resolveClose(revision, failed).catch(() => {
      approved = undefined;
      if (active) toast("Не удалось закрыть окно. Повторите попытку", "error");
    }).finally(() => { resolving = false; });
  }
  window.addEventListener("beforeunload", guard);
  return () => {
    active = false;
    clearTimeout(expiry);
    observe();
    window.removeEventListener("beforeunload", guard);
  };
}
