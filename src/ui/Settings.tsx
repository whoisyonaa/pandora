import { Cloud, Download, FileUp, KeyRound, Lock, LogOut, Palette, RefreshCw, Shield, Trash2, Upload } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import {
  changeMasterPassword,
  detectImport,
  errorText,
  exportEncrypted,
  exportPlainCsv,
  importText,
  lock,
  nextFrame,
  removeLegacyCopy,
  removeQuickUnlock,
  setBiometric,
  syncNow,
  toast,
  updateLocal,
  useStore,
} from "../app/store";
import { validateWebDav } from "../app/webdav";
import { estimateStrength } from "../core/strength";
import type { WebDavConfig } from "../core/types";
import { platform } from "../platform";
import { PinSetupSheet } from "./auth/QuickUnlock";
import { ask } from "./dialogs";
import { ago } from "./hooks";
import { setPrefs, usePrefs, type Accent } from "./prefs";
import { Button, SecretField, Segmented, StrengthMeter, Switch, TextField } from "./primitives";
import { Sheet } from "./Sheet";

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

function Line({ title, desc, children }: { title: string; desc?: ReactNode; children?: ReactNode }) {
  return (
    <div className="settings-line">
      <div className="settings-line-text">
        <span className="settings-line-title">{title}</span>
        {desc && <span className="settings-line-desc">{desc}</span>}
      </div>
      {children && <div className="settings-line-control">{children}</div>}
    </div>
  );
}

export function Settings() {
  return (
    <div className="settings">
      <SecuritySection />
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
  const setSec = (patch: Partial<typeof security>) => updateLocal((l) => ({ ...l, security: { ...l.security, ...patch } }));

  return (
    <Section icon={<Shield size={16} />} title="Безопасность">
      <Line title="Блокировать после бездействия">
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
      <Line title="Очищать буфер обмена" desc="После копирования пароля">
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
      <Switch
        label="Скрывать от снимков экрана"
        description={p.kind === "android" ? "И в списке недавних приложений" : "Окно не попадёт в скриншоты и записи экрана"}
        checked={security.screenProtection}
        onChange={(v) => {
          setSec({ screenProtection: v });
          void p.setScreenProtection(v);
        }}
      />
      {p.kind !== "web" && (
        <Line title="Вход по PIN" desc={unlock?.pin ? "Включён на этом устройстве" : "Мастер-пароль нужен при каждом входе"}>
          {unlock?.pin ? (
            <div className="btn-row">
              <Button onClick={() => setPinOpen(true)}>Сменить</Button>
              <Button tone="ghost" onClick={() => void removeQuickUnlock().then(() => toast("Вход по PIN отключён"))}>
                Отключить
              </Button>
            </div>
          ) : (
            <Button onClick={() => setPinOpen(true)}>Включить</Button>
          )}
        </Line>
      )}
      {p.supportsBiometrics && unlock?.pin && (
        <Switch
          label="Отпечаток или лицо"
          checked={Boolean(unlock?.biometric)}
          onChange={(v) => void setBiometric(v).catch((e) => toast(errorText(e), "error"))}
        />
      )}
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
      <PinSetupSheet open={pinOpen} onClose={() => setPinOpen(false)} />
      <ChangePasswordSheet open={pwOpen} onClose={() => setPwOpen(false)} />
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
    if (next.length < 10 || estimateStrength(next).score < 2) return setError("Новый пароль слишком простой");
    if (next !== again) return setError("Пароли не совпадают");
    setBusy(true);
    setError(null);
    await nextFrame();
    try {
      await changeMasterPassword(cur, next);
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
    <Sheet open={open} onClose={onClose} title="Сменить мастер-пароль" size="small">
      <form
        className="dialog-form"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <SecretField label="Текущий пароль" autoComplete="current-password" value={cur} onChange={(e) => setCur(e.target.value)} autoFocus />
        <SecretField label="Новый пароль" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} />
        <StrengthMeter password={next} />
        <SecretField label="Новый пароль ещё раз" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} error={error} />
        <p className="dialog-body">PIN на этом устройстве продолжит работать. На других устройствах новый пароль начнёт действовать после синхронизации.</p>
        <div className="dialog-actions">
          <Button type="button" tone="ghost" onClick={onClose}>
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
  url: "https://app.koofr.net/dav/Koofr",
  username: "",
  password: "",
  remotePath: "pandora-vault.v2.pdv",
  legacyRemotePath: null,
  legacyMerged: true,
  lastSyncAt: null,
  lastEtag: null,
};

function SyncSection() {
  const dav = useStore((s) => s.session!.local.webdav);
  const sync = useStore((s) => s.sync);
  const [form, setForm] = useState<WebDavConfig>(dav ?? EMPTY_DAV);
  const [editing, setEditing] = useState(!dav);
  const [error, setError] = useState<string | null>(null);

  const save = () => {
    const problem = validateWebDav(form);
    if (problem) return setError(problem);
    const prev = useStore.getState().session!.local.webdav;
    const sameTarget = prev && prev.url === form.url && prev.remotePath === form.remotePath;
    updateLocal((l) => ({ ...l, webdav: { ...form, url: form.url.trim(), username: form.username.trim(), remotePath: form.remotePath.trim(), lastEtag: sameTarget ? prev.lastEtag : null } }));
    setEditing(false);
    setError(null);
    void syncNow();
  };

  const askPassword = async () => {
    await ask({
      title: sync.needsPassword === "legacy" ? "Файл прошлой версии" : "Другое хранилище",
      body:
        sync.needsPassword === "legacy"
          ? "На сервере есть файл Pandora 0.x. Введите мастер-пароль от него, и записи из него добавятся в хранилище."
          : "Файл на сервере создан на другом устройстве с отдельным хранилищем. Введите его мастер-пароль, чтобы объединить их. После этого PIN нужно будет задать заново.",
      confirm: "Объединить",
      input: { label: "Мастер-пароль от файла на сервере", secret: true },
      run: async (pw) => {
        await syncNow({ password: pw });
        const st = useStore.getState().sync;
        if (st.status === "error") throw new Error(st.message ?? "Не получилось");
      },
    });
  };

  return (
    <Section icon={<Cloud size={16} />} title="Синхронизация">
      {editing ? (
        <form
          className="settings-form"
          onSubmit={(e) => {
            e.preventDefault();
            save();
          }}
        >
          <p className="settings-note">Хранилище шифруется на устройстве до отправки. Сервер видит только зашифрованный файл. Подойдёт любой WebDAV, например Koofr или Nextcloud.</p>
          <TextField label="Адрес WebDAV" type="url" autoCapitalize="off" value={form.url} onChange={(e) => setForm({ ...form, url: e.target.value })} />
          <TextField label="Логин" autoCapitalize="off" autoComplete="off" value={form.username} onChange={(e) => setForm({ ...form, username: e.target.value })} />
          <SecretField label="Пароль приложения" autoComplete="off" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} hint="В Koofr: Настройки → Пароли приложений" />
          <TextField label="Файл на сервере" autoCapitalize="off" value={form.remotePath} onChange={(e) => setForm({ ...form, remotePath: e.target.value })} error={error} />
          <div className="btn-row">
            {dav && (
              <Button type="button" tone="ghost" onClick={() => (setForm(dav), setEditing(false))}>
                Отмена
              </Button>
            )}
            <Button type="submit" tone="primary">
              Сохранить и синхронизировать
            </Button>
          </div>
        </form>
      ) : (
        <>
          <Line
            title={dav!.username}
            desc={
              sync.status === "running"
                ? "Синхронизация…"
                : sync.status === "error"
                  ? sync.message
                  : `Последняя синхронизация: ${ago(dav!.lastSyncAt)}`
            }
          >
            <Button icon={<RefreshCw size={15} className={sync.status === "running" ? "spin" : undefined} />} disabled={sync.status === "running"} onClick={() => void syncNow()}>
              Синхронизировать
            </Button>
          </Line>
          {sync.needsPassword && (
            <Line title="Нужно действие" desc={sync.message}>
              <Button tone="primary" onClick={() => void askPassword()}>
                Ввести пароль
              </Button>
            </Line>
          )}
          <Line title="Файл" desc={`${dav!.url.replace(/^https:\/\//, "")} / ${dav!.remotePath}`}>
            <div className="btn-row">
              <Button onClick={() => setEditing(true)}>Изменить</Button>
              <Button
                tone="ghost"
                icon={<LogOut size={15} />}
                onClick={async () => {
                  const ok = await ask({ title: "Отключить синхронизацию?", body: "Файл на сервере останется. Данные на этом устройстве не изменятся.", confirm: "Отключить" });
                  if (ok === null) return;
                  updateLocal((l) => ({ ...l, webdav: null }));
                  useStore.setState({ sync: { status: "off", message: null, needsPassword: null } });
                  setForm(EMPTY_DAV);
                  setEditing(true);
                }}
              >
                Отключить
              </Button>
            </div>
          </Line>
        </>
      )}
    </Section>
  );
}

function DataSection() {
  const hasLegacy = useStore((s) => s.hasLegacy);
  const legacyInfo = useStore((s) => s.session!.local.legacy);
  const fileRef = useRef<HTMLInputElement>(null);

  const onFile = async (file: File) => {
    if (file.size > 50 * 1024 * 1024) return toast("Файл слишком большой", "error");
    const text = await file.text();
    const kind = detectImport(text);
    if (kind === "unknown") return toast("Формат файла не распознан", "error");
    if (kind === "csv") {
      const ok = await ask({ title: "Импорт CSV", body: `Добавить записи из «${file.name}»? Точные дубликаты будут пропущены. После импорта удалите CSV: в нём пароли открытым текстом.`, confirm: "Импортировать" });
      if (ok === null) return;
      try {
        toast(await importText(text));
      } catch (e) {
        toast(errorText(e), "error");
      }
      return;
    }
    // Encrypted files: try without a password first (own backups), then ask.
    try {
      toast(await importText(text));
      return;
    } catch {
      /* needs password */
    }
    await ask({
      title: kind === "legacy" ? "Файл Pandora 0.x" : "Резервная копия",
      body: "Введите мастер-пароль, которым зашифрован файл.",
      confirm: "Импортировать",
      input: { label: "Мастер-пароль", secret: true },
      run: async (pw) => toast(await importText(text, pw)),
    });
  };

  return (
    <Section icon={<FileUp size={16} />} title="Импорт и экспорт">
      <Line title="Импорт" desc="CSV из Google, Chrome, Bitwarden, KeePassXC, Firefox; файлы Pandora .pandora и .pdv">
        <Button icon={<Upload size={15} />} onClick={() => fileRef.current?.click()}>
          Выбрать файл
        </Button>
        <input
          ref={fileRef}
          type="file"
          accept=".csv,.pandora,.pdv,.json,text/csv,application/json"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f) void onFile(f);
          }}
        />
      </Line>
      <Line title="Зашифрованная копия" desc="Файл .pdv, открывается мастер-паролем">
        <Button icon={<Download size={15} />} onClick={() => void exportEncrypted().catch((e) => toast(errorText(e), "error"))}>
          Сохранить
        </Button>
      </Line>
      <Line title="Экспорт в CSV" desc="Без шифрования. Нужен, чтобы перейти в другой менеджер паролей">
        <Button
          tone="ghost"
          onClick={() =>
            void ask({
              title: "Экспорт без шифрования",
              body: "Любой, у кого окажется этот файл, увидит все пароли. Подтвердите мастер-паролем.",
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
          desc={legacyInfo.migratedAt ? `Перенесена ${ago(legacyInfo.migratedAt)}. Удалите старую копию, когда убедитесь, что всё на месте` : "Старое хранилище ещё лежит на устройстве"}
        >
          <Button
            tone="ghost"
            icon={<Trash2 size={15} />}
            onClick={async () => {
              const ok = await ask({ title: "Удалить старую копию?", body: "Будут удалены данные Pandora 0.x на этом устройстве. Новое хранилище не затронется.", confirm: "Удалить", danger: true });
              if (ok === null) return;
              await removeLegacyCopy();
              toast("Старая копия удалена");
            }}
          >
            Удалить
          </Button>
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
      <Line title="Тема">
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
      <Line title={`Pandora ${p.version}`} desc="Шифрование: Argon2id (64 МиБ) и AES-256-GCM. Данные хранятся только на ваших устройствах и, если включено, в вашем WebDAV." />
    </Section>
  );
}
