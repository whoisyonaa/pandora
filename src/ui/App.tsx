import { useEffect, useLayoutEffect } from "react";
import { markActivity, popMobile, resumeSync, startLockWatch, useStore } from "../app/store";
import { platform } from "../platform";
import { confirmDiscard } from "./vault/EntryEditor";
import { QuickUnlockOffer } from "./auth/QuickUnlock";
import { Unlock } from "./auth/Unlock";
import { Welcome } from "./auth/Welcome";
import { Recovery } from "./Transfer";
import { ConflictReview } from "./ConflictReview";
import { ContextMenuHost, closeMenu } from "./ContextMenu";
import { Desktop } from "./Desktop";
import { guardDesktopExit } from "./desktopExit";
import { DialogHost, closeDialog } from "./dialogs";
import { useIsMobile } from "./hooks";
import { Mobile } from "./Mobile";
import { Toasts } from "./Toasts";
import { FolderPickerHost, closePicker } from "./vault/FolderPicker";
import { AndroidMark } from "./AndroidMark";

// Keep one native listener through boot, auth, orientation changes and the vault.
// Return false only when the system is free to minimise the current activity.
function onAndroidBack(): boolean {
  if (closeDialog()) return true;
  if (document.querySelector(".sheet")) {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    return true;
  }
  const st = useStore.getState();
  if (st.phase !== "unlocked") return false;
  if (st.mobileStack.at(-1) === "edit") {
    void confirmDiscard().then(ok => {
      const current = useStore.getState();
      if (ok && current.session?.key === st.session?.key && current.editing === st.editing &&
          current.mobileStack.at(-1) === "edit") popMobile();
    });
    return true;
  }
  if (popMobile()) return true;
  if (st.tab === "vault") return false;
  useStore.setState({ tab: "vault" });
  return true;
}

export function App() {
  const phase = useStore((s) => s.phase);
  const authRevision = useStore((s) => s.authRevision);
  const mobile = useIsMobile();
  const conflictId = useStore((s) => s.conflicts?.generation ?? s.conflicts?.etag);
  const saveError = useStore((s) => s.saveError);
  useEffect(guardDesktopExit, []);
  useLayoutEffect(startLockWatch, []);
  useEffect(() => platform().kind === "android" ? platform().onBack(onAndroidBack) : undefined, []);
  useLayoutEffect(() => {
    if (phase !== "unlocked") { closeDialog(true); closeMenu(); closePicker(); }
  }, [phase, authRevision]);

  useEffect(() => {
    if (phase !== "unlocked") return;
    const onAct = () => markActivity();
    const online = () => { if (!document.hidden) void resumeSync(); };
    window.addEventListener("online", online);
    window.addEventListener("pointerdown", onAct, { passive: true });
    window.addEventListener("keydown", onAct);
    window.addEventListener("wheel", onAct, { passive: true });
    return () => {
      window.removeEventListener("online", online);
      window.removeEventListener("pointerdown", onAct);
      window.removeEventListener("keydown", onAct);
      window.removeEventListener("wheel", onAct);
    };
  }, [phase]);

  return (
    <>
      {phase === "boot" && <div className="boot" aria-busy="true" />}
      {phase === "welcome" && <Welcome key={authRevision} />}
      {phase === "recover" && <Recovery key={authRevision} />}
      {phase === "locked" && <Unlock key={authRevision} />}
      {phase === "unlocked" && (mobile ? <Mobile /> : <Desktop />)}
      {phase === "unlocked" && <QuickUnlockOffer />}
      {phase === "unlocked" && saveError && <div role="alert" className="danger-banner">Не удалось сохранить изменения. {saveError}</div>}
      {phase === "unlocked" && conflictId && <ConflictReview key={conflictId} />}
      {phase !== "boot" && <DialogHost />}
      {phase === "unlocked" && <FolderPickerHost />}
      {phase === "unlocked" && <ContextMenuHost />}
      <Toasts />
    </>
  );
}

export function Unsupported({ message }: { message: string }) {
  return (
    <main className="auth">
      <div className="auth-card">
        {document.documentElement.dataset.platform === "android"
          ? <AndroidMark /> : <img className="auth-logo" src="./pandora-mark.svg" alt="" width={44} height={44} />}
        <h1>Pandora</h1>
        <p className="auth-lead">{message}</p>
      </div>
    </main>
  );
}
