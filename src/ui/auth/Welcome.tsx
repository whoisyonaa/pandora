import { ArrowRight, FileUp, ShieldCheck } from "lucide-react";
import { useRef, useState } from "react";
import { createVault, errorText, migrateLegacy, nextAuthFrame, toast, useStore } from "../../app/store";
import { readImportFile } from "../../core/readImportFile";
import { extractLegacyEncrypted } from "../../core/legacy";
import { estimateStrength } from "../../core/strength";
import { ask } from "../dialogs";
import { plural } from "../hooks";
import { Button, SecretField, StrengthMeter } from "../primitives";
import { TransferButton } from "../Transfer";
import { AuthLayout } from "./AuthLayout";

export function Welcome() {
  const hasLegacy = useStore((s) => s.hasLegacy);
  const [mode, setMode] = useState<"migrate" | "create">(hasLegacy ? "migrate" : "create");
  return mode === "migrate" ? <Migrate onFresh={() => setMode("create")} /> : <Create canMigrate={hasLegacy} onMigrate={() => setMode("migrate")} />;
}

function Migrate({ onFresh }: { onFresh: () => void }) {
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [step, setStep] = useState("");

  const submit = async () => {
    if (busy) return;
    if (!password) return setError("Введите мастер-пароль");
    setBusy(true);
    setError(null);
    setStep("Расшифровываю старое хранилище");
    try {
      await nextAuthFrame();
      const stats = await migrateLegacy(password);
      toast(migratedSummary(stats));
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
      setStep("");
    }
  };

  return (
    <AuthLayout>
      <h1>Pandora обновилась</h1>
      <p className="auth-lead">Ваши пароли из прошлой версии на месте. Введите тот же мастер-пароль, и они перенесутся в новое хранилище.</p>
      <form
        className="auth-form"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <SecretField label="Мастер-пароль от прошлой версии" autoFocus autoComplete="current-password" enterKeyHint="go" value={password} onChange={(e) => setPassword(e.target.value)} error={error} disabled={busy} />
        <Button tone="primary" block type="submit" busy={busy}>
          {busy ? step : "Перенести пароли"}
        </Button>
      </form>
      <ul className="auth-points">
        <li>
          <ShieldCheck size={16} /> Старая копия остаётся нетронутой, пока вы сами её не удалите
        </li>
        <li>
          <ShieldCheck size={16} /> Мастер-пароль не меняется
        </li>
      </ul>
      <button
        className="link-btn"
        disabled={busy}
        onClick={async () => {
          const ok = await ask({
            title: "Начать с пустого хранилища?",
            body: "Старые пароли не будут перенесены сейчас. Их можно импортировать позже: Настройки → Импорт, пока старая копия не удалена.",
            confirm: "Начать с нуля",
          });
          if (ok !== null) onFresh();
        }}
      >
        Начать с пустого хранилища
      </button>
      <TransferButton auth />
    </AuthLayout>
  );
}

function Create({ canMigrate, onMigrate }: { canMigrate: boolean; onMigrate: () => void }) {
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const strength = estimateStrength(password);

  const submit = async () => {
    if (busy) return;
    if (password.length < 10) return setError("Нужно не меньше 10 символов");
    if (strength.score < 2) return setError("Пароль легко подобрать. Добавьте слов или символов");
    if (password !== confirm) return setError("Пароли не совпадают");
    setBusy(true);
    setError(null);
    try {
      await nextAuthFrame();
      await createVault(password);
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  };

  const importOld = async (file: File) => {
    const revision = useStore.getState().authRevision;
    let text: string;
    try { text = await readImportFile(file); }
    catch (error) { toast(errorText(error), "error"); return; }
    if (useStore.getState().phase !== "welcome" || revision !== useStore.getState().authRevision) return;
    if (!extractLegacyEncrypted(text)) {
      await ask({ title: "Файл не подошёл", body: "Это не файл синхронизации или экспорта Pandora 0.x.", confirm: "Понятно", cancel: "Закрыть" });
      return;
    }
    await ask({
      title: "Перенос из файла",
      body: "Введите мастер-пароль, которым был зашифрован этот файл. Он станет мастер-паролем нового хранилища.",
      confirm: "Перенести",
      input: { label: "Мастер-пароль", secret: true },
      run: async (pw) => {
        const stats = await migrateLegacy(pw, text);
        toast(migratedSummary(stats));
      },
    });
  };

  return (
    <AuthLayout>
      <h1>Новое хранилище</h1>
      <p className="auth-lead">Мастер-пароль шифрует всё содержимое. Его нельзя восстановить, поэтому выберите тот, который точно запомните.</p>
      <form
        className="auth-form"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <SecretField label="Мастер-пароль" autoFocus autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} disabled={busy} />
        <StrengthMeter password={password} />
        <SecretField label="Ещё раз" autoComplete="new-password" enterKeyHint="go" value={confirm} onChange={(e) => setConfirm(e.target.value)} error={error} disabled={busy} />
        <Button tone="primary" block type="submit" busy={busy} icon={<ArrowRight size={16} />}>
          Создать
        </Button>
      </form>
      <p className="auth-tip">Совет: 4–5 случайных слов запомнить легче, чем короткий набор символов, а подобрать сложнее.</p>
      <div className="auth-alt">
        <TransferButton auth />
        {canMigrate ? (
          <button className="link-btn" onClick={onMigrate}>
            Перенести пароли из прошлой версии
          </button>
        ) : (
          <button className="link-btn" onClick={() => fileRef.current?.click()}>
            <FileUp size={15} /> Перенести из файла Pandora 0.x
          </button>
        )}
        <input
          ref={fileRef}
          type="file"
          accept=".pandora,.json,application/json"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f) void importOld(f);
          }}
        />
      </div>
    </AuthLayout>
  );
}

export function migratedSummary(s: { entries: number; trashed: number; folders: number }) {
  return `Перенесено ${s.entries} ${plural(s.entries, "запись", "записи", "записей")}, ${s.folders} ${plural(s.folders, "папка", "папки", "папок")}${s.trashed ? `, в корзине ${s.trashed}` : ""}`;
}
