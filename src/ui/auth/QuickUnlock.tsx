import { Fingerprint } from "lucide-react";
import { useState } from "react";
import { errorText, setBiometric, setPin, toast, useStore } from "../../app/store";
import { platform } from "../../platform";
import { Sheet } from "../Sheet";
import { PinInput } from "./PinInput";
import { Button, Switch } from "../primitives";

/** PIN setup. Used right after creating/migrating a vault and from Settings. */
export function PinSetupSheet({ open, onClose, intro }: { open: boolean; onClose: () => void; intro?: string }) {
  const [pin, setPinValue] = useState("");
  const [again, setAgain] = useState("");
  const [bio, setBio] = useState(platform().supportsBiometrics);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    if (busy) return;
    if (!/^\d{4,12}$/.test(pin)) return setError("PIN — от 4 до 12 цифр");
    if (/^(\d)\1+$/.test(pin) || "01234567890".includes(pin) || "09876543210".includes(pin)) return setError("Такой PIN угадают первым. Выберите другой");
    if (pin !== again) return setError("PIN не совпадает");
    setBusy(true);
    try {
      await setPin(pin);
      if (platform().supportsBiometrics && (bio || useStore.getState().unlockStatus?.biometric)) {
        await setBiometric(bio).catch(() => toast(bio ? "Биометрию включить не удалось" : "Не удалось подтвердить отключение биометрии", "error"));
      }
      toast("Быстрый вход включён");
      onClose();
    } catch (e) {
      setError(errorText(e));
    }
    setBusy(false);
  };

  return (
    <Sheet open={open} busy={busy} onClose={onClose} title="Быстрый вход" size="small">
      <form
        className="dialog-form"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <p className="dialog-body">{intro ?? "PIN открывает хранилище только на этом устройстве. После 5 ошибок он сбрасывается, и нужен мастер-пароль."}</p>
        <PinInput label="PIN, от 4 до 12 цифр" hint="Лучше 6 и больше. После пяти ошибок понадобится мастер-пароль." autoFocus value={pin} disabled={busy} onChange={setPinValue} />
        <PinInput label="Повторите PIN" value={again} disabled={busy} onChange={setAgain} error={error} />
        {platform().supportsBiometrics && <Switch checked={bio} disabled={busy} onChange={setBio} label="Вход по отпечатку или лицу" />}
        <div className="dialog-actions">
          <Button type="button" tone="ghost" disabled={busy} onClick={onClose}>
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
  const renewing = useStore((s) => !!s.unlockStatus?.keyId && s.unlockStatus.keyId === s.fileKeyId);
  const kind = platform().kind;
  if (!offer || kind === "web") return null;
  return (
    <PinSetupSheet
      open
      onClose={() => useStore.setState({ offerQuickUnlock: false })}
      intro={renewing ?
        "Обновите PIN для этой версии Pandora. После первого сохранения старый быстрый вход перестанет работать. Без нового PIN понадобится мастер-пароль." :
        "Чтобы не вводить мастер-пароль каждый раз, задайте PIN для этого устройства. Мастер-пароль понадобится, если PIN сбросится."}
    />
  );
}
