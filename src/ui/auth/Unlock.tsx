import { Delete, Fingerprint, KeyRound, Lock } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { errorText, nextFrame, unlockWithBiometric, unlockWithPassword, unlockWithPin, useStore } from "../../app/store";
import { useIsMobile } from "../hooks";
import { Button, SecretField, TextField } from "../primitives";
import { AuthLayout } from "./AuthLayout";

export function Unlock() {
  const status = useStore((s) => s.unlockStatus);
  const notice = useStore((s) => s.notice);
  const mobile = useIsMobile();
  const [mode, setMode] = useState<"pin" | "password">(status?.pin ? "pin" : "password");
  const [bioTried, setBioTried] = useState(false);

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
    if (status?.biometric && !bioTried) {
      setBioTried(true);
      void bio();
    }
  }, [status, bioTried, bio]);

  return (
    <AuthLayout
      footer={
        status?.pin && (
          <button className="link-btn" onClick={() => setMode(mode === "pin" ? "password" : "pin")}>
            {mode === "pin" ? "Войти по мастер-паролю" : "Войти по PIN"}
          </button>
        )
      }
    >
      <h1>Pandora</h1>
      {notice ? <p className="auth-notice">{notice}</p> : <p className="auth-lead">Хранилище заблокировано</p>}
      {mode === "pin" && status?.pin ? (
        mobile ? <PinPad biometric={status.biometric} onBiometric={bio} attempts={status.attemptsLeft} /> : <PinField attempts={status.attemptsLeft} />
      ) : (
        <PasswordForm />
      )}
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
        if (!password) return;
        setBusy(true);
        setError(null);
        await nextFrame();
        try {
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
  return n <= 0 ? "PIN сброшен. Войдите по мастер-паролю" : `Неверный PIN. Осталось попыток: ${n}`;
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
      <TextField label="PIN" type="password" inputMode="numeric" autoComplete="off" autoFocus maxLength={12} value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))} error={error} hint={attempts < 5 ? `Осталось попыток: ${attempts}` : undefined} disabled={busy} />
      <Button tone="primary" block type="submit" busy={busy} disabled={pin.length < 6} icon={<KeyRound size={16} />}>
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

  return (
    <div className="pinpad">
      <div className={`pin-dots${shake ? " shake" : ""}`} aria-label={`Введено цифр: ${pin.length}`}>
        {Array.from({ length: Math.max(6, pin.length) }, (_, i) => (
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
          <button className="pin-key is-aux" aria-label="Войти по отпечатку" onClick={onBiometric}>
            <Fingerprint size={26} />
          </button>
        ) : (
          <span />
        )}
        <button className="pin-key" onClick={() => press("0")}>
          0
        </button>
        {pin.length >= 6 ? (
          <button className="pin-key is-go" aria-label="Войти" disabled={busy} onClick={() => void submit(pin)}>
            OK
          </button>
        ) : (
          <button className="pin-key is-aux" aria-label="Стереть" onClick={() => setPin(pin.slice(0, -1))}>
            <Delete size={24} />
          </button>
        )}
      </div>
    </div>
  );
}
