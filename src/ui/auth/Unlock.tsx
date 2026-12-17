import { reviewedCopy } from "../../content/reviewedCopy";
import { Delete, Fingerprint, KeyRound, Lock } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { errorText, nextAuthFrame, unlockWithBiometric, unlockWithPassword, unlockWithPin, useStore } from "../../app/store";
import { useIsMobile } from "../hooks";
import { PinInput } from "./PinInput";
import { Button, SecretField } from "../primitives";
import { TransferButton } from "../Transfer";
import { AuthLayout } from "./AuthLayout";

export function Unlock() {
  const status = useStore((s) => s.unlockStatus);
  const notice = useStore((s) => s.notice);
  const mobile = useIsMobile();
  const [mode, setMode] = useState<"pin" | "password">(status?.pin ? "pin" : "password");
  // Automatic prompting is for first launch only, never for a system lock.
  const bioTried = useRef(useStore.getState().authRevision > 0);

  useEffect(() => {
    if (!status?.pin && mode === "pin") setMode("password");
  }, [status, mode]);

  const bio = useCallback(async () => {
    try {
      await unlockWithBiometric();
    } catch {
      /* cancelled: stay on PIN */
    }
  }, []);

  useEffect(() => {
    if (status?.biometric && !bioTried.current) {
      bioTried.current = true;
      void bio();
    }
  }, [status, bio]);

  return (
    <AuthLayout
      keypad={mobile && mode === "pin" && !!status?.pin}
      footer={
        status?.pin && (
          <button className="link-btn" onClick={() => setMode(mode === "pin" ? "password" : "pin")}>
            {mode === "pin" ? "Войти по мастер-паролю" : "Войти по PIN"}
          </button>
        )
      }
    >
      <h1>С возвращением</h1>
      {notice ? <p className="auth-notice">{notice}</p> : <p className="auth-lead">Хранилище заблокировано</p>}
      {mode === "pin" && status?.pin ? (
        mobile ? <PinPad biometric={status.biometric} onBiometric={bio} attempts={status.attemptsLeft} /> : <PinField attempts={status.attemptsLeft} />
      ) : (
        <PasswordForm />
      )}
      <TransferButton auth />
    </AuthLayout>
  );
}

function PasswordForm() {
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <form
      className="auth-form"
      onSubmit={async (e) => {
        e.preventDefault();
        if (busy || !password) return;
        setBusy(true);
        setError(null);
        try {
          await nextAuthFrame();
          await unlockWithPassword(password);
        } catch (err) {
          setError(errorText(err));
          setBusy(false);
        }
      }}
    >
      <SecretField label="Мастер-пароль" autoFocus autoComplete="current-password" enterKeyHint="go" value={password} onChange={(e) => setPassword(e.target.value)} error={error} disabled={busy} />
      <Button tone="primary" block type="submit" busy={busy} icon={<Lock size={16} />}>
        Разблокировать
      </Button>
    </form>
  );
}

function attemptsText(n: number) {
  return n <= 0 ? reviewedCopy.pinResetSignIn : `Неверный PIN. Осталось попыток: ${n}`;
}

function PinField({ attempts }: { attempts: number }) {
  const [pin, setPin] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <form
      className="auth-form"
      onSubmit={async (e) => {
        e.preventDefault();
        if (busy || pin.length < 4) return;
        setBusy(true);
        try {
          const left = await unlockWithPin(pin);
          if (useStore.getState().phase !== "unlocked") {
            setError(attemptsText(left));
            setPin("");
          }
        } catch (err) {
          setError(errorText(err));
        }
        setBusy(false);
      }}
    >
      <PinInput label="PIN" autoFocus value={pin} onChange={(v) => { setPin(v); setError(null); }} error={error} hint={attempts < 5 ? `Осталось попыток: ${attempts}` : undefined} disabled={busy} />
      <Button tone="primary" block type="submit" busy={busy} disabled={pin.length < 4} icon={<KeyRound size={16} />}>
        Войти
      </Button>
    </form>
  );
}

function PinPad({ biometric, onBiometric, attempts }: { biometric: boolean; onBiometric: () => void; attempts: number }) {
  const [pin, setPin] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [shake, setShake] = useState(false);

  const submit = async (value: string) => {
    if (busy || value.length < 4) return;
    setBusy(true);
    try {
      const left = await unlockWithPin(value);
      if (useStore.getState().phase !== "unlocked") {
        setError(attemptsText(left));
        setShake(true);
        navigator.vibrate?.(60);
        setTimeout(() => setShake(false), 400);
        setPin("");
      }
    } catch (err) {
      setError(errorText(err));
      setPin("");
    }
    setBusy(false);
  };

  const press = (d: string) => {
    if (busy || pin.length >= 12) return;
    setError(null);
    setPin(pin + d);
  };

  useEffect(() => {
    const keyDown = (event: KeyboardEvent) => {
      if (busy || event.altKey || event.ctrlKey || event.metaKey || event.repeat || document.querySelector(".sheet")) return;
      if (/^[0-9]$/.test(event.key)) { event.preventDefault(); press(event.key); }
      else if (event.key === "Backspace") { event.preventDefault(); setPin(pin.slice(0, -1)); }
      else if (event.key === "Enter" && !(event.target instanceof HTMLButtonElement)) { event.preventDefault(); void submit(pin); }
    };
    window.addEventListener("keydown", keyDown);
    return () => window.removeEventListener("keydown", keyDown);
  });
  return (
    <div className="pinpad">
      <div className={`pin-dots${shake ? " shake" : ""}`} role="status" aria-live="polite" aria-label={`Введено цифр: ${pin.length}`}>
        {Array.from({ length: Math.max(4, pin.length) }, (_, i) => (
          <span key={i} className={i < pin.length ? "on" : ""} />
        ))}
      </div>
      <p className={`pin-msg${error ? " is-error" : ""}`} role="alert">
        {error ?? (attempts < 5 ? `Осталось попыток: ${attempts}` : "\u00a0")}
      </p>
      <div className="pin-grid">
        {["1", "2", "3", "4", "5", "6", "7", "8", "9"].map((d) => (
          <button key={d} className="pin-key" onClick={() => press(d)}>
            {d}
          </button>
        ))}
        {biometric ? (
          <button className="pin-key is-aux" aria-label="Войти по отпечатку" disabled={busy} onClick={onBiometric}>
            <Fingerprint size={26} />
          </button>
        ) : (
          <span />
        )}
        <button className="pin-key" onClick={() => press("0")}>
          0
        </button>
        <button className="pin-key is-aux" aria-label="Стереть" disabled={!pin.length || busy} onClick={() => setPin(pin.slice(0, -1))}>
          <Delete size={24} />
        </button>
      </div>
      <Button tone="primary" className="pin-confirm" block disabled={pin.length < 4} busy={busy} onClick={() => void submit(pin)}>Войти</Button>
    </div>
  );
}
