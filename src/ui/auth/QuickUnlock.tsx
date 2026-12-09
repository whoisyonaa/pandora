import { Fingerprint } from "lucide-react";
import { useState } from "react";
import { errorText, setBiometric, setPin, toast, useStore } from "../../app/store";
import { platform } from "../../platform";
import { Sheet } from "../Sheet";
import { Button, Switch, TextField } from "../primitives";

/** PIN setup. Used right after creating/migrating a vault and from Settings. */
export function PinSetupSheet({ open, onClose, intro }: { open: boolean; onClose: () => void; intro?: string }) {
  const [pin, setPinValue] = useState("");
  const [again, setAgain] = useState("");
  const [bio, setBio] = useState(platform().supportsBiometrics);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    if (!/^\d{6,12}$/.test(pin)) return setError("PIN — от 6 до 12 цифр");
    if (/^(\d)\1+$/.test(pin) || "01234567890".includes(pin) || "09876543210".includes(pin)) return setError("Такой PIN угадают первым. Выберите другой");
    if (pin !== again) return setError("PIN не совпадает");
    setBusy(true);
    try {
      await setPin(pin);
      if (bio && platform().supportsBiometrics) await setBiometric(true).catch(() => toast("Биометрию включить не удалось", "error"));
      toast("Быстрый вход включён");
      onClose();
    } catch (e) {
      setError(errorText(e));
    }
    setBusy(false);
  };

  return (
    <Sheet open={open} onClose={onClose} title="Быстрый вход" size="small">
      <form
        className="dialog-form"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <p className="dialog-body">{intro ?? "PIN открывает хранилище только на этом устройстве. После 5 ошибок он сбрасывается, и нужен мастер-пароль."}</p>
        <TextField label="PIN, от 6 цифр" type="password" inputMode="numeric" autoComplete="off" autoFocus maxLength={12} value={pin} onChange={(e) => setPinValue(e.target.value.replace(/\D/g, ""))} />
        <TextField label="Повторите PIN" type="password" inputMode="numeric" autoComplete="off" maxLength={12} value={again} onChange={(e) => setAgain(e.target.value.replace(/\D/g, ""))} error={error} />
        {platform().supportsBiometrics && <Switch checked={bio} onChange={setBio} label="Вход по отпечатку или лицу" />}
        <div className="dialog-actions">
          <Button type="button" tone="ghost" onClick={onClose}>
            Не сейчас
          </Button>
          <Button type="submit" tone="primary" busy={busy} icon={platform().supportsBiometrics ? <Fingerprint size={16} /> : undefined}>
            Включить
          </Button>
        </div>
      </form>
    </Sheet>
  );
}

export function QuickUnlockOffer() {
  const offer = useStore((s) => s.offerQuickUnlock);
  const kind = platform().kind;
  if (!offer || kind === "web") return null;
  return (
    <PinSetupSheet
      open
      onClose={() => useStore.setState({ offerQuickUnlock: false })}
      intro="Чтобы не вводить мастер-пароль каждый раз, задайте PIN для этого устройства. Мастер-пароль понадобится, если PIN сбросится."
    />
  );
}
