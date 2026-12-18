import { settingsCopy as copy } from "../content/settings";
import { ExternalLink } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  KOOFR_DEFAULT_FOLDER, KOOFR_WEB_APP, KoofrError, inspectKoofr, makeKoofrConfig, verifyKoofrWrites,
  type KoofrErrorCode, type KoofrFields, type KoofrTransport, type KoofrProbeResult,
} from "../app/koofr";
import type { WebDavConfig } from "../core/types";
import { Button, TextField } from "./primitives";
import { Sheet } from "./Sheet";
import "./koofr-setup.css";

export type KoofrSetupProps = {
  open: boolean;
  onClose: () => void;
  http: KoofrTransport;
  onReadOnly?: (config: WebDavConfig) => Promise<unknown>;
  onEnable: (config: WebDavConfig) => Promise<void>;
  openExternal: (url: typeof KOOFR_WEB_APP) => void;
  locale?: "ru" | "en";
  initial?: Pick<KoofrFields, "folder" | "email">;
};
const words = {
  ru: {
    intro: "Koofr хранит зашифрованную копию хранилища для синхронизации через интернет.",
    open: "Открыть Koofr", folder: "Папка в Koofr", mail: "Почта входа в Koofr", password: "Пароль приложения",
    create: "В Koofr нажмите «+» → Create Folder. Создайте папку Pandora или выберите своё имя.",
    generate: "Откройте аватар → Preferences → Password → App passwords → Generate new password. Назовите его, например Pandora (ПК). Для второго устройства создайте новый пароль.",
    same: "На обоих устройствах укажите одну и ту же папку.",
    passwordHint: "Вставьте пароль, созданный для приложения. Обычный пароль Koofr не подойдёт.",
    check: "Проверить подключение", enabled: "Связь есть. Папка доступна.",
    pending: "Связь есть. Доступ к папке проверим при записи.",
    verify: "Проверить безопасную запись", verified: "Безопасная запись подтверждена.",
    canary: "Pandora создаст и удалит маленький пробный файл. В нём нет записей хранилища.",
    enable: "Подключить", cancel: "Отмена",
  },
  en: {
    intro: "Koofr stores an encrypted copy of your vault so your devices can sync over the internet.",
    open: "Open Koofr", folder: "Koofr folder", mail: "Koofr sign-in email", password: "App password",
    create: "In Koofr, select + → Create Folder. Name it Pandora or choose your own name.",
    generate: "Open your profile picture → Preferences → Password → App passwords → Generate new password. Name it, for example, Pandora (PC). Generate a new password for your other device.",
    same: "Use the same folder on both devices.",
    passwordHint: "Paste the password you generated, not your Koofr account password.",
    check: "Check connection", enabled: "Connected. The folder is available.",
    pending: "Connected. The write check will verify the folder.",
    verify: "Check safe writes", verified: "Safe writes verified.",
    canary: "Pandora will create and remove a small test file. It contains no vault entries.",
    enable: "Connect", cancel: "Cancel",
  },
};

const messages: Record<"ru" | "en", Record<KoofrErrorCode, string>> = {
  ru: {
    folder: "Укажите имя одной папки, до 60 знаков, без точек и косых черт.",
    email: "Проверьте почту, с которой входите в Koofr.",
    password: "Введите пароль приложения из Koofr.",
    address: "Проверьте имя папки в Koofr.",
    auth: "Koofr не принял почту или пароль приложения. Проверьте их и повторите.",
    network: "Не удалось проверить подключение. Проверьте интернет. Если в папке уже есть файл, проверьте, что это копия Pandora.",
    "missing-folder": "Папка не найдена. Создайте её в Koofr и проверьте имя.",
    busy: "Koofr временно недоступен. Повторите позже.",
    "unsafe-etag": "Koofr не подтвердил версию файла. Pandora не будет записывать данные.",
    "unsafe-write": "Koofr не подтвердил безопасную запись. Синхронизация не подключена.",
    cleanup: "Не удалось удалить пробный файл. Откройте папку Koofr и удалите:",
    cancelled: "Проверка остановлена.",
  },
  en: {
    folder: "Enter one folder name, at most 60 characters, with no dots or slashes.",
    email: "Check the email you use to sign in to Koofr.",
    password: "Enter the app password you generated in Koofr.",
    address: "Check the folder name in Koofr.",
    auth: "Koofr rejected the email or app password. Check them and try again.",
    network: "Could not verify the connection. Check your internet. If the folder already contains a file, check that it is a Pandora copy.",
    "missing-folder": "That folder is missing. Create it in Koofr and check the name.",
    busy: "Koofr is temporarily unavailable. Try again later.",
    "unsafe-etag": "Koofr did not confirm the file version. Pandora will not write data.",
    "unsafe-write": "Koofr did not confirm safe writes. Sync is still off.",
    cleanup: "Pandora could not remove the test file. Open the Koofr folder and remove:",
    cancelled: "The check stopped.",
  },
};

function explain(error: unknown): { code: KoofrErrorCode; cleanupFile?: string } {
  if (error instanceof KoofrError) return { code:error.code, cleanupFile:error.cleanupFile };
  const status = (error as {status?:unknown} | null)?.status;
  if (status === 401 || status === 403) return {code:"auth"};
  if (typeof status === "number" && (status === 429 || status >= 500)) return {code:"busy"};
  return {code:"network"};
}

export function KoofrGuide({openExternal}: {openExternal?: KoofrSetupProps["openExternal"]}) {
  return <details className="koofr-help">
    <summary>{copy.guide}</summary>
    <p>{copy.intro}</p>
    {openExternal && <Button type="button" icon={<ExternalLink size={16} />} onClick={() => openExternal(KOOFR_WEB_APP)}>{words.ru.open}</Button>}
    <ol>{copy.steps.map(step => <li key={step}>{step}</li>)}</ol>
  </details>;
}

export function KoofrSetup({open, onClose, http, onReadOnly, onEnable, openExternal, locale = "ru", initial}: KoofrSetupProps) {
  const t = words[locale];
  const folder = initial?.folder ?? KOOFR_DEFAULT_FOLDER;
  const email = initial?.email ?? "";
  const [fields, setFields] = useState<KoofrFields>({folder, email, appPassword:""});
  const [read, setRead] = useState<{config:WebDavConfig; probe:KoofrProbeResult} | null>(null);
  const [ready, setReady] = useState<WebDavConfig | null>(null);
  const [busy, setBusy] = useState<"check" | "verify" | "enable" | null>(null);
  const [error, setError] = useState<ReturnType<typeof explain> | null>(null);
  const generation = useRef(0);
  const active = useRef(false);

  useEffect(() => {
    active.current = false;
    ++generation.current;
    setFields({folder, email, appPassword:""});
    setRead(null); setReady(null); setError(null); setBusy(null);
    return () => { ++generation.current; };
  }, [open, folder, email]);

  const edit = (key: keyof KoofrFields, value: string) => {
    if (active.current) return;
    ++generation.current;
    setFields(previous => ({...previous,[key]:value}));
    setRead(null); setReady(null); setError(null);
  };
  const close = () => {
    if (active.current) return;
    ++generation.current;
    setFields({folder, email, appPassword:""}); setRead(null); setReady(null); setBusy(null); setError(null);
    onClose();
  };

  async function run(step: NonNullable<typeof busy>) {
    if (active.current || !open) return;
    active.current = true;
    const task = ++generation.current;
    const check = () => {
      if (task !== generation.current) throw new KoofrError("cancelled");
    };
    setBusy(step); setError(null);
    try {
      if (step === "check") {
        setRead(null); setReady(null);
        const config = makeKoofrConfig(fields);
        const probe = await inspectKoofr(http, config, check);
        await onReadOnly?.(config);
        check();
        setRead({config,probe});
      } else if (step === "verify" && read) {
        setReady(null);
        const koofrProof = await verifyKoofrWrites(http, read.config, check);
        check();
        setReady({...read.config,koofrProof});
      } else if (step === "enable" && ready) {
        await onEnable(ready);
        check();
        active.current = false;
        close();
      }
    } catch (failure) {
      if (task === generation.current) setError(explain(failure));
    } finally {
      if (task === generation.current) {
        active.current = false;
        setBusy(null);
      }
    }
  }

  return (
    <Sheet open={open} onClose={close} busy={busy !== null} title="Koofr">
      <div className="koofr-setup">
        <div className="koofr-guide">
          <p>{t.intro}</p>
          <Button tone="ghost" icon={<ExternalLink size={16} aria-hidden />} disabled={busy !== null}
            onClick={() => openExternal(KOOFR_WEB_APP)}>{t.open}</Button>
          {locale === "ru" ? <KoofrGuide /> : <ol><li>{t.create}</li><li>{t.generate}</li></ol>}
        </div>
        <form onSubmit={event => { event.preventDefault(); void run("check"); }}>
          <TextField label={t.folder} hint={t.same} value={fields.folder} maxLength={60}
            autoComplete="off" disabled={busy !== null} onChange={event => edit("folder",event.target.value)} />
          <TextField label={t.mail} value={fields.email} type="email" maxLength={500} autoComplete="off"
            autoCapitalize="none" spellCheck={false} disabled={busy !== null} onChange={event => edit("email",event.target.value)} />
          <TextField label={t.password} hint={t.passwordHint} value={fields.appPassword} type="password" maxLength={2000}
            autoComplete="off" autoCapitalize="none" spellCheck={false} disabled={busy !== null} onChange={event => edit("appPassword",event.target.value)} />
          <Button type="submit" tone={read ? "secondary" : "primary"} disabled={busy !== null} busy={busy === "check"}>
            {t.check}
          </Button>
        </form>
        <div aria-live="polite" className="koofr-info">{ready ? t.verified : read ?
          (read.probe.folderVerified ? t.enabled : t.pending) : null}</div>
        {error && <div className="koofr-error" role="alert">{messages[locale][error.code]} {error.cleanupFile && <code>{error.cleanupFile}</code>}</div>}
        {read && !ready && <div className="koofr-consent">
          <p>{t.canary}</p>
          <Button tone="primary" disabled={busy !== null} busy={busy === "verify"} onClick={() => void run("verify")}>{t.verify}</Button>
        </div>}
        <div className="btn-row koofr-footer">
          <Button tone="ghost" disabled={busy !== null} onClick={close}>{t.cancel}</Button>
          {ready && <Button tone="primary" disabled={busy !== null} busy={busy === "enable"} onClick={() => void run("enable")}>
            {t.enable}
          </Button>}
        </div>
      </div>
    </Sheet>
  );
}
