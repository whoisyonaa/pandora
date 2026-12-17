import { reviewedCopy } from "../content/reviewedCopy";
import { Cloud, Download, FileUp, KeyRound, Lock, LogOut, Palette, RefreshCw, Shield, Trash2 } from "lucide-react";
import { useState, type ReactNode } from "react";
import {
  changeMasterPassword,
  changeScreenProtection,
  connectionWarning,
  errorText,
  exportEncrypted,
  exportPlainCsv,
  saveSyncConfig,
  lock,
  nextAuthFrame,
  removeLegacyCopy,
  removeQuickUnlock,
  setBiometric,
  syncNow,
  testSyncConnection,
  toast,
  updateLocal,
  useStore,
} from "../app/store";
import { validateWebDav, LOCAL_PATH, isLocal } from "../app/webdav";
import { TransferButton } from "./Transfer";
import { estimateStrength } from "../core/strength";
import type { WebDavConfig } from "../core/types";
import { AutofillSettings } from "./Autofill";
import { availableAutofill } from "../platform/autofill";
import { platform } from "../platform";
import { PinSetupSheet } from "./auth/QuickUnlock";
import { ask } from "./dialogs";
import { ago } from "./hooks";
import { setPrefs, usePrefs, type Accent } from "./prefs";
import { Button, SecretField, Segmented, StrengthMeter, Switch, TextField } from "./primitives";
import { Sheet } from "./Sheet";
import { KoofrSetup } from "./KoofrSetup";
import { KOOFR_DEFAULT_FOLDER, KoofrError, koofrFolderFromConfig } from "../app/koofr";
import { UpdateCheck } from "./UpdateCheck";
import { authorCredit } from "../content/author";

const settingsLocale = (): "ru" | "en" => /^ru(?:-|$)/i.test(navigator.language) ? "ru" : "en";

function Section({ icon, title, children }: { icon: ReactNode; title: string; children: ReactNode }) {
  return (
    <section className="settings-section">
      <h2 className="settings-title">
        {icon}
        {title}
      </h2>
      <div className="card settings-card">{children}</div>
    </section>
  );
}

function Line({ title, desc, children, stretch }: { title: string; desc?: ReactNode; children?: ReactNode; stretch?: boolean }) {
  return (
    <div className="settings-line">
      <div className="settings-line-text">
        <span className="settings-line-title">{title}</span>
        {desc && <span className="settings-line-desc">{desc}</span>}
      </div>
      {children && <div className="settings-line-control" data-stretch={stretch}>{children}</div>}
    </div>
  );
}

export function Settings() {
  const autofill = availableAutofill();
  return (
    <div className="settings">
      <SecuritySection />
      {autofill && <Section icon={<KeyRound size={16} />} title="Автозаполнение"><AutofillSettings native={autofill} /></Section>}
      <SyncSection />
      <DataSection />
      <AppearanceSection />
      <AboutSection />
    </div>
  );
}

function SecuritySection() {
  const security = useStore((s) => s.session!.local.security);
  const unlock = useStore((s) => s.unlockStatus);
  const [pinOpen, setPinOpen] = useState(false);
  const [pwOpen, setPwOpen] = useState(false);
  const p = platform();
  const [screenBusy, setScreenBusy] = useState(false);
  const [quickBusy, setQuickBusy] = useState(false);
  async function updateQuick(action: () => Promise<void>, success?: string) {
    if (quickBusy) return;
    const wrap = useStore.getState().session?.wrap;
    setQuickBusy(true);
    try {
      await action();
      if (success && useStore.getState().session?.wrap === wrap) toast(success);
    } catch (error) {
      if (useStore.getState().session?.wrap === wrap) toast(errorText(error), "error");
    } finally { setQuickBusy(false); }
  }
  const setSec = (patch: Partial<typeof security>) => {
    try { updateLocal((l) => ({ ...l, security: { ...l.security, ...patch } })); }
    catch (error) { toast(errorText(error), "error"); }
  };

  return (
    <Section icon={<Shield size={16} />} title="Безопасность">
      <Line stretch title="Блокировать после бездействия">
        <Segmented
          label="Автоблокировка"
          value={String(security.autoLockMinutes)}
          onChange={(v) => setSec({ autoLockMinutes: Number(v) })}
          options={["1", "5", "15", "60"].map((v) => ({ value: v, label: `${v} мин` }))}
        />
      </Line>
      {p.kind === "android" && (
        <Switch label="Блокировать в фоне" description="Если приложение свёрнуто дольше 15 секунд" checked={security.lockOnBackground} onChange={(v) => setSec({ lockOnBackground: v })} />
      )}
      <Line stretch title="Очищать буфер обмена" desc={p.kind === "android" ? "Только свою копию. В фоне Android может отложить очистку" : "Если текст и формат не изменились"}>
        <Segmented
          label="Очистка буфера"
          value={String(security.clipboardClearSeconds)}
          onChange={(v) => setSec({ clipboardClearSeconds: Number(v) })}
          options={[
            { value: "15", label: "15 с" },
            { value: "30", label: "30 с" },
            { value: "90", label: "90 с" },
            { value: "0", label: "Нет" },
          ]}
        />
      </Line>
      {p.kind !== "web" && <Switch
        label="Скрывать от снимков экрана"
        description={p.kind === "android" ? "В том числе в списке недавних приложений" : reviewedCopy.windowCaptureDescription}
        checked={security.screenProtection} disabled={screenBusy}
        onChange={async (value) => {
          setScreenBusy(true);
          try { await changeScreenProtection(value); }
          catch (error) { toast(errorText(error), "error"); }
          finally { setScreenBusy(false); }
        }}
      />}
      {p.kind !== "web" && (
        <Line title="Вход по PIN" desc={unlock?.pin ? "Включён на этом устройстве" : "Мастер-пароль нужен при каждом входе"}>
          {unlock?.pin ? (
            <div className="btn-row">
              <Button disabled={quickBusy} onClick={() => setPinOpen(true)}>Сменить</Button>
              <Button tone="ghost" disabled={quickBusy} onClick={() => void updateQuick(removeQuickUnlock, "Вход по PIN отключён")}>
                Отключить
              </Button>
            </div>
          ) : (
            <Button disabled={quickBusy} onClick={() => setPinOpen(true)}>Включить</Button>
          )}
        </Line>
      )}
      {p.supportsBiometrics && unlock?.pin && (
        <Switch
          label="Отпечаток или лицо"
          checked={Boolean(unlock?.biometric)}
          disabled={quickBusy} onChange={(v) => void updateQuick(() => setBiometric(v))}
        />
      )}
      {p.fetchIcon && <Switch label="Иконки сайтов" description="После ввода нового адреса запрашивать /favicon.ico у самого сайта по HTTPS. Сайт увидит ваш IP и домен, но не путь, логин или пароль."
        checked={!!security.autoIcons} onChange={(autoIcons) => setSec({ autoIcons })} />}
      <Line title="Мастер-пароль">
        <Button icon={<KeyRound size={15} />} onClick={() => setPwOpen(true)}>
          Сменить
        </Button>
      </Line>
      <Line title="Заблокировать сейчас" desc={p.kind === "electron" ? "Ctrl+L" : undefined}>
        <Button icon={<Lock size={15} />} onClick={() => void lock()}>
          Заблокировать
        </Button>
      </Line>
      {pinOpen && <PinSetupSheet open onClose={() => setPinOpen(false)} />}
      {pwOpen && <ChangePasswordSheet open onClose={() => setPwOpen(false)} />}
    </Section>
  );
}

function ChangePasswordSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [cur, setCur] = useState("");
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    if (busy) return;
    if (next.length < 10 || estimateStrength(next).score < 2) return setError("Новый пароль слишком простой");
    if (next !== again) return setError("Пароли не совпадают");
    setBusy(true);
    setError(null);
    const session = useStore.getState().session;
    if (!session) return;
    const { key, wrap } = session;
    try {
      await nextAuthFrame();
      if (useStore.getState().session?.wrap !== wrap) throw new Error("Сеанс изменился. Повторите действие");
      await changeMasterPassword(cur, next);
      if (useStore.getState().session?.key !== key) return;
      toast("Мастер-пароль изменён");
      setCur("");
      setNext("");
      setAgain("");
      onClose();
    } catch (e) {
      setError(errorText(e));
    }
    setBusy(false);
  };
  return (
    <Sheet open={open} busy={busy} onClose={onClose} title="Сменить мастер-пароль" size="small">
      <form
        className="dialog-form"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <SecretField label="Текущий пароль" disabled={busy} autoComplete="current-password" value={cur} onChange={(e) => setCur(e.target.value)} autoFocus />
        <SecretField label="Новый пароль" disabled={busy} autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} />
        <StrengthMeter password={next} />
        <SecretField label="Новый пароль ещё раз" disabled={busy} autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} error={error} />
        <p className="dialog-body">Быстрый вход нужно будет настроить заново. На других устройствах новый пароль начнёт действовать после синхронизации.</p>
        <div className="dialog-actions">
          <Button type="button" tone="ghost" disabled={busy} onClick={onClose}>
            Отмена
          </Button>
          <Button type="submit" tone="primary" busy={busy}>
            Сменить
          </Button>
        </div>
      </form>
    </Sheet>
  );
}

const EMPTY_DAV: WebDavConfig = {
  provider: "webdav", url: "", username: "", password: "", remotePath: "pandora-vault.v2.pdv",
  legacyRemotePath: null, legacyMerged: true, lastSyncAt: null, lastEtag: null,
};

function koofrInitial(config: WebDavConfig | null) {
  if (config?.provider !== "koofr") return undefined;
  // Keep Settings usable if restored local data contains an obsolete Koofr destination.
  let folder = KOOFR_DEFAULT_FOLDER;
  try { folder = koofrFolderFromConfig(config); }
  catch (error) { if (!(error instanceof KoofrError)) throw error; }
  return { folder, email:config.username };
}

function SyncSection() {
  const hint = useStore((s) => s.session!.local.legacy.webdavHint);
  const config = useStore((s) => s.session!.local.webdav);
  const sync = useStore((s) => s.sync);
  const [form, setForm] = useState<WebDavConfig>(EMPTY_DAV);
  const [editing, setEditing] = useState(!config && !!hint);
  const [koofrOpen, setKoofrOpen] = useState(false);
  const [error, setError] = useState("");
  const [pending, setPending] = useState<"check" | "save" | null>(null);
  const [checked, setChecked] = useState("");
  const busy = pending !== null;
  const clearMessages = () => { setError(""); setChecked(""); };
  const local = isLocal(form);
  const io = platform();
  const locale = settingsLocale();
  const save = async (checkOnly = false) => {
    if (busy) return;
    clearMessages();
    const problem = validateWebDav(form);
    if (problem) return setError(problem);
    setPending(checkOnly ? "check" : "save");
    try {
      if (checkOnly) { setChecked(await testSyncConnection(form)); return; }
      const risk = connectionWarning(config, form);
      if (risk && await ask({
        title:"Сменить подключение?",
        body:(risk === "receipt"
          ? reviewedCopy.serverReplaceUnverified
          : "Есть локальные изменения. Они останутся на этом устройстве, но могут отсутствовать на прежнем сервере.") +
          " Новая синхронизация затронет всё хранилище.",
        confirm:"Сменить и синхронизировать",
      }) === null) return;
      await saveSyncConfig(form, config);
      setEditing(false);
      setForm(EMPTY_DAV);
    } catch (e) { setError(errorText(e)); }
    finally { setPending(null); }
  };
  const enterPassword = async () => {
    await ask({
      title: sync.needsPassword === "legacy" ? "Старая копия WebDAV" : "Мастер-пароль на сервере",
      body: sync.needsPassword === "changed"
        ? reviewedCopy.serverPasswordChoice
        : sync.needsPassword === "legacy" ? "Данные из файла 0.x будут объединены. Исходный файл останется без изменений."
        : "После объединения устройства будут использовать этот пароль. Быстрый вход потребуется настроить заново. Рекомендуется заранее сохранить копии.",
      input: { label: "Мастер-пароль копии", secret: true },
      confirm: "Подтвердить",
      run: async (password) => {
        if (!password) throw new Error("Укажите пароль");
        const current = useStore.getState();
        if (current.sync.status === "running") throw new Error("Дождитесь завершения синхронизации");
        if (current.session?.local.webdav !== config ||
          (current.sync.needsPassword && current.sync.needsPassword !== sync.needsPassword)) {
          throw new Error("Запрос изменился. Закройте окно и проверьте состояние синхронизации");
        }
        await syncNow({ password });
        const state = useStore.getState();
        if (state.session?.local.webdav !== config && state.session?.local.webdav?.pendingPublish &&
            state.sync.status === "error" && !state.sync.needsPassword) return;
        if (state.sync.status !== "ok" && !state.conflicts) throw new Error(state.sync.message ?? "Не удалось завершить синхронизацию. Повторите попытку");
      },
    });
  };
  const disconnect = async () => {
    const ok = await ask({
      title: "Отключить синхронизацию?",
      body: "На сервере останется зашифрованный файл. Настройки подключения на этом устройстве будут удалены." +
        (config?.pendingPublish ? " После отключения Pandora не сможет проверить результат прошлой отправки." :
          config?.pendingChanges ? " Неподтверждённые изменения останутся на этом устройстве." : ""),
      confirm: "Отключить", run: () => saveSyncConfig(null, config),
    });
    if (ok !== null) { setForm(EMPTY_DAV); setEditing(false); clearMessages(); }
  };
  return <Section icon={<Cloud size={16} />} title="Синхронизация">
    {!config && !editing && <Line stretch title={locale === "ru" ? "Через интернет" : "Over the internet"}
      desc={locale === "ru" ? "Одна папка Koofr для обоих устройств. Свой сервер не нужен." : "One Koofr folder for both devices. No server to set up."}>
      <div className="btn-row"><Button tone="primary" onClick={() => setKoofrOpen(true)}>Koofr</Button>
        <Button tone="ghost" onClick={() => { setForm(EMPTY_DAV); setEditing(true); clearMessages(); }}>
          {locale === "ru" ? "Другой сервер" : "Other server"}
        </Button>
      </div>
    </Line>}
    <KoofrSetup open={koofrOpen} locale={locale} onClose={() => setKoofrOpen(false)} http={io.http}
      openExternal={io.openExternal} onReadOnly={testSyncConnection}
      initial={koofrInitial(config)}
      onEnable={async (next) => {
        if (connectionWarning(config,next) && await ask({
          title:"Сменить подключение?", body:"Локальные записи сохранятся. Pandora больше не сможет проверить неподтверждённую отправку на прежний сервер.",
          confirm:"Сменить подключение",
        }) === null) throw new KoofrError("cancelled");
        await saveSyncConfig(next,config);
        setEditing(false);
      }} />
    {!editing && config && sync.status !== "running" && (config.pendingPublish || config.pendingChanges || sync.retry) &&
      <p className="sync-check is-pending" role="status">
        {config.pendingPublish ? <>
          <strong>Отправка без подтверждения.</strong> Сервер мог сохранить изменения. Синхронизируйте ещё раз:
          Pandora сверит копии до отправки новых данных.
        </> : config.pendingChanges && <>
          <strong>Есть локальные изменения.</strong>
          {!sync.retry && " До подтверждения синхронизации они остаются на этом устройстве."}
        </>}
        {sync.retry && <> Повтор в <time dateTime={new Date(sync.retry.at).toISOString()}>
          {new Date(sync.retry.at).toLocaleTimeString("ru-RU")}</time>
          {sync.retry.kind === "network" ? " или при восстановлении связи" : ""}, пока хранилище открыто.</>}
      </p>}
    {editing ? <form className="settings-sync dialog-form" aria-busy={busy} inert={busy} onChangeCapture={clearMessages} onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <Segmented label="Сервис синхронизации" value={local ? "local" : "webdav"}
        options={[{ label: "WebDAV", value: "webdav" }, { label: "Локальный сервер", value: "local" }]}
        onChange={(provider) => {
          if (form.provider === provider) return;
          setForm({ ...EMPTY_DAV, provider, remotePath: provider === "local" ? LOCAL_PATH : EMPTY_DAV.remotePath });
          clearMessages();
        }} />
      {!local && !config && hint && <div className="dav-hint" role="note">
        <strong>WebDAV из Pandora 0.x отключён</strong>
        <span>Сервер: <bdi dir="ltr">{hint.origin}</bdi></span>
        <span>Файл: <bdi dir="auto">{hint.legacyRemotePath}</bdi></span>
        <p>Адрес папки и данные входа введите заново. До подключения запросов не будет.</p>
        <Button type="button" tone="ghost" disabled={busy} onClick={() => {
          setForm((v) => ({ ...v, remotePath: hint.remotePath, legacyRemotePath: hint.legacyRemotePath, legacyMerged: false }));
          clearMessages();
        }}>Подставить имена файлов</Button>
      </div>}
      <p className="dialog-body">{local
        ? "Укажите любой совместимый сервер Pandora. На сервер уйдёт только зашифрованный снимок. Для каждого устройства выпустите отдельный токен."
        : "Укажите HTTPS-адрес папки WebDAV. Для безопасной записи сервер должен поддерживать сильный ETag и условное обновление."}</p>
      <TextField label={local ? "Адрес сервера" : "Адрес WebDAV"} type="text" inputMode="url" autoComplete="off" autoCapitalize="off" spellCheck={false}
        placeholder={local ? "vault.example.net:9443" : "https://…/dav/folder"}
        hint={local ? "IP-адрес или домен с портом. Требуется доверенный HTTPS-сертификат." : undefined}
        value={form.url} onChange={(e) => {
          const url = e.target.value;
          const clear = form.url && form.url !== url && !!form.password;
          if (clear) setChecked(local ? "Адрес изменился. Укажите токен для нового сервера" : "Адрес изменился. Введите пароль приложения заново");
          setForm({ ...form, url, password: clear ? "" : form.password });
        }} />
      {!local && <TextField label="Логин" autoCapitalize="off" autoComplete="off" value={form.username} onChange={(e) => {
        const username = e.target.value;
        const clear = form.username && form.username.trim() !== username.trim() && !!form.password;
        if (clear) setChecked("Логин изменился. Введите пароль приложения заново");
        setForm({ ...form, username, password:clear ? "" : form.password });
      }} />}
      <SecretField label={local ? "Токен устройства" : "Пароль приложения"} autoComplete="off" value={form.password}
        onChange={(e) => setForm({ ...form, password: e.target.value })} />
      {!local && <>
        <TextField label="Файл на сервере" autoCapitalize="off" value={form.remotePath} onChange={(e) => setForm({ ...form, remotePath: e.target.value })} />
        <Switch label="Импортировать файл Pandora 0.x" description={reviewedCopy.legacyVaultServerMigration}
          checked={!!form.legacyRemotePath && !form.legacyMerged}
          onChange={(on) => { clearMessages(); setForm({ ...form, legacyRemotePath: on ? "pandora-vault.pandora" : null, legacyMerged: !on }); }} />
        {form.legacyRemotePath !== null && !form.legacyMerged && <TextField label="Старый файл" value={form.legacyRemotePath}
          onChange={(e) => setForm({ ...form, legacyRemotePath: e.target.value })} />}
      </>}
      {checked && <p className="sync-check" role="status">{checked}</p>}
      {error && <p role="alert" className="field-error">{error}</p>}
      <div className="btn-row">
        <Button type="button" tone="ghost" disabled={busy} onClick={() => { setEditing(false); setForm(EMPTY_DAV); clearMessages(); }}>Отмена</Button>
        <Button type="button" disabled={busy} busy={pending === "check"} onClick={() => void save(true)}>Проверить связь</Button>
        <Button type="submit" tone="primary" disabled={busy} busy={pending === "save"}>Подключить и синхронизировать</Button>
      </div>
    </form> : config ? <>
      <Line title={config.provider === "koofr" ? "Koofr" : isLocal(config) ? "Локальный сервер" : "WebDAV"} desc={config.url.replace(/^https:\/\//i, "")}>
        <div className="btn-row">
          <Button onClick={() => {
            if (config.provider === "koofr") { setKoofrOpen(true); return; }
            const { provider, url, username, password, remotePath, legacyRemotePath, legacyMerged } = config;
            setForm({ ...EMPTY_DAV, provider, url, username, password, remotePath, legacyRemotePath, legacyMerged });
            setEditing(true); clearMessages();
          }}>Изменить</Button>
          <Button tone="ghost" icon={<LogOut size={15} />} onClick={() => void disconnect()}>Отключить</Button>
        </div>
      </Line>
      <Line title={sync.status === "running" ? "Синхронизация…" : sync.status === "error" ? "Нужно внимание" : "Последняя синхронизация: " + ago(sync.checkedAt ?? config.lastSyncAt)}
        desc={sync.message ?? (isLocal(config) ? (config.lastRevision ? "Ревизия " + config.lastRevision : "Подключение к серверу") : config.remotePath)}>
        {sync.needsPassword ? <Button tone="primary" onClick={() => void enterPassword()}>Ввести пароль</Button> :
          <Button icon={<RefreshCw size={15} className={sync.status === "running" ? "spin" : undefined} />}
            disabled={sync.status === "running"} onClick={() => void syncNow()}>Синхронизировать</Button>}
      </Line>
    </> : null}
  </Section>;
}

function DataSection() {
  const hasLegacy = useStore((s) => s.hasLegacy);
  const legacyInfo = useStore((s) => s.session!.local.legacy);
  return (
    <Section icon={<FileUp size={16} />} title="Импорт и экспорт">
      <Line title="Проверить и импортировать" desc="Выбор строк CSV, отдельных записей из Pandora 0.x и .pdv или локальных резервных копий">
        <TransferButton />
      </Line>
      <Line title="Зашифрованная копия" desc="Файл .pdv, открывается мастер-паролем">
        <Button icon={<Download size={15} />} onClick={() => void exportEncrypted().catch((e) => toast(errorText(e), "error"))}>
          Сохранить
        </Button>
      </Line>
      <Line title="Экспорт в CSV" desc="Файл для таблиц. Значения, похожие на формулы, получают апостроф. Коды, история и настройки не экспортируются. Для точной копии нужен .pdv">
        <Button
          tone="ghost"
          onClick={() =>
            void ask({
              title: "Экспорт без шифрования",
              body: "В CSV пароли видны всем, кто откроет файл. Защита от формул может изменить начало значений. Для точной копии используйте .pdv. Подтвердите мастер-паролем.",
              confirm: "Экспортировать",
              danger: true,
              input: { label: "Мастер-пароль", secret: true },
              run: (pw) => exportPlainCsv(pw),
            })
          }
        >
          Экспортировать
        </Button>
      </Line>
      {hasLegacy && (
        <Line
          title="Копия из Pandora 0.x"
          desc={legacyInfo.migratedAt && legacyInfo.sourceDigest
            ? `Перенесена ${ago(legacyInfo.migratedAt)}. Перед удалением проверьте записи и сохраните отдельную копию .pdv`
            : "Местная копия сохранена. Pandora не может подтвердить перенос именно этой версии, поэтому удаление недоступно."}
        >
          {legacyInfo.sourceDigest && <Button tone="ghost" icon={<Trash2 size={15} />}
            onClick={() => void ask({
              title: "Удалить старую копию?",
              body: "Будет удалена только перенесённая копия Pandora 0.x на этом устройстве. Новое хранилище не затронется. Подтвердите действующим мастер-паролем.",
              confirm: "Удалить", danger: true,
              input: { label: "Мастер-пароль", secret: true },
              run: async (password) => { await removeLegacyCopy(password); toast("Старая копия удалена"); },
            })}>Удалить</Button>}
        </Line>
      )}
    </Section>
  );
}

const ACCENTS: { id: Accent; label: string }[] = [
  { id: "graphite", label: "Графит" },
  { id: "mint", label: "Мята" },
  { id: "sky", label: "Небо" },
  { id: "amber", label: "Янтарь" },
  { id: "rose", label: "Роза" },
];

function AppearanceSection() {
  const prefs = usePrefs();
  return (
    <Section icon={<Palette size={16} />} title="Оформление">
      <Line stretch title="Тема">
        <Segmented
          label="Тема"
          value={prefs.theme}
          onChange={(theme) => setPrefs({ theme })}
          options={[
            { value: "dark", label: "Тёмная" },
            { value: "light", label: "Светлая" },
            { value: "system", label: "Как в системе" },
          ]}
        />
      </Line>
      <Line title="Акцент">
        <div className="swatches" role="radiogroup" aria-label="Акцентный цвет">
          {ACCENTS.map((a) => (
            <button key={a.id} role="radio" aria-checked={prefs.accent === a.id} aria-label={a.label} title={a.label} className={`swatch sw-${a.id}`} onClick={() => setPrefs({ accent: a.id })} />
          ))}
        </div>
      </Line>
      <Switch label="Компактный список" checked={prefs.compact} onChange={(compact) => setPrefs({ compact })} />
    </Section>
  );
}

function AboutSection() {
  const p = platform();
  return (
    <Section icon={<Shield size={16} />} title="О приложении">
      <Line stretch title={settingsLocale() === "ru" ? "Обновления" : "Updates"}>
        <UpdateCheck platform={p} locale={settingsLocale()} />
      </Line>
      <Line title={authorCredit.title[settingsLocale()]} desc={authorCredit.value} />
      <Line title={`Pandora ${p.version}`} desc="Шифрование: Argon2id (64 МиБ) и AES-256-GCM. Данные хранятся только на ваших устройствах и, если включено, в зашифрованной копии на выбранном сервере." />
    </Section>
  );
}
