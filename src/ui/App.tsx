import { useEffect } from "react";
import { markActivity, startLockWatch, useStore } from "../app/store";
import { QuickUnlockOffer } from "./auth/QuickUnlock";
import { Unlock } from "./auth/Unlock";
import { Welcome } from "./auth/Welcome";
import { ContextMenuHost } from "./ContextMenu";
import { Desktop } from "./Desktop";
import { DialogHost } from "./dialogs";
import { useIsMobile } from "./hooks";
import { Mobile } from "./Mobile";
import { Toasts } from "./Toasts";
import { FolderPickerHost } from "./vault/FolderPicker";

export function App() {
  const phase = useStore((s) => s.phase);
  const mobile = useIsMobile();

  useEffect(() => {
    if (phase !== "unlocked") return;
    const stop = startLockWatch();
    const onAct = () => markActivity();
    window.addEventListener("pointerdown", onAct, { passive: true });
    window.addEventListener("keydown", onAct);
    window.addEventListener("wheel", onAct, { passive: true });
    return () => {
      stop();
      window.removeEventListener("pointerdown", onAct);
      window.removeEventListener("keydown", onAct);
      window.removeEventListener("wheel", onAct);
    };
  }, [phase]);

  return (
    <>
      {phase === "boot" && <div className="boot" aria-busy="true" />}
      {phase === "welcome" && <Welcome />}
      {phase === "locked" && <Unlock />}
      {phase === "unlocked" && (mobile ? <Mobile /> : <Desktop />)}
      {phase === "unlocked" && <QuickUnlockOffer />}
      <DialogHost />
      <FolderPickerHost />
      <ContextMenuHost />
      <Toasts />
    </>
  );
}

export function Unsupported({ message }: { message: string }) {
  return (
    <main className="auth">
      <div className="auth-card">
        <img className="auth-logo" src="./pandora-mark.svg" alt="" width={44} height={44} />
        <h1>Pandora</h1>
        <p className="auth-lead">{message}</p>
      </div>
    </main>
  );
}
