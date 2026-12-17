import { ArrowRight, Check, Fingerprint, Smartphone, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { changeAutofillBinding, errorText, toast, useStore } from "../app/store";
import { cancelDerivations } from "../core/derive";
import { isLogin, unlockAccounts, type AutofillAccount, type AutofillTarget } from "../core/autofill";
import type { AutofillBinding, Entry } from "../core/types";
import { platform } from "../platform";
import type { AutofillBridge, AutofillStatus } from "../platform/autofill";
import { AuthLayout } from "./auth/AuthLayout";
import { ask } from "./dialogs";
import { Button, IconButton, SecretField, TextField } from "./primitives";
import { Sheet } from "./Sheet";
import { PAGE, Pages } from "./Pages";
import { similarRows } from "./similarRows";

function Target({ target }: { target: AutofillTarget }) {
  return <div className="fill-target">
    <Smartphone aria-hidden size={20} />
    <div><strong dir="auto">{target.label}</strong><code dir="ltr">{target.packageName}</code></div>
    <details>
      <summary><Fingerprint size={15} aria-hidden /> Подпись приложения</summary>
      <code dir="ltr">SHA-256 · {target.signer}</code>
    </details>
  </div>;
}

const NO_BINDINGS: AutofillBinding[] = [];

type AccountLabel = Pick<AutofillAccount, "id" | "title" | "username" | "createdAt">;

function distinguish(account: AccountLabel, rank?: {position: number; count: number}) {
  if (!rank) return "";
  return "Похожие записи: " + rank.position + " из " + rank.count + " · создано " +
    new Date(account.createdAt).toLocaleString("ru");
}

// Do not display a login on the settings screen unless there are two bindings
// with the same visible title for this package. Never count unlinked accounts.
function bindingLabels(apps: AutofillBinding[], entries?: Entry[]) {
  const labels = new Map<AutofillBinding, {title: string; hint: string}>();
  if (!apps.length || !entries) return labels;
  const ids = new Set(apps.map(b => b.entryId));
  const linked = new Map<string, AccountLabel>();
  for (const e of entries) {
    if (ids.has(e.id) && isLogin(e)) {
      const { id, title, username, createdAt } = e;
      linked.set(id, { id, title, username, createdAt });
    }
  }
  const groups = new Map<string, (AccountLabel & {binding: AutofillBinding})[]>();
  for (const binding of apps) {
    const account = linked.get(binding.entryId);
    if (!account) continue;
    const group = groups.get(binding.packageName) ?? [];
    group.push({ ...account, binding });
    groups.set(binding.packageName, group);
  }
  for (const group of groups.values()) {
    const titles = similarRows(group);
    const twins = similarRows(group, account => account.username);
    for (const account of group) {
      const hint = titles.has(account.id)
        ? [account.username || "Без логина", distinguish(account, twins.get(account.id))].filter(Boolean).join(" · ")
        : "";
      labels.set(account.binding, { title: account.title, hint });
    }
  }
  return labels;
}

// Bound the DOM even when a vault has tens of thousands of eligible records.
// Only title and username participate in search: a result count must not reveal
// password or note fragments.
function AccountList<T extends AutofillAccount>({ accounts, choose, busy, search = false }: {
  accounts: T[]; choose: (account: T, hint: string) => Promise<void>; busy: boolean; search?: boolean;
}) {
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const twins = useMemo(() => similarRows(accounts, e => e.username), [accounts]);
  const visible = useMemo(() => {
    const term = query.trim().toLocaleLowerCase("ru");
    return !term ? accounts : accounts.filter(e => e.title.toLocaleLowerCase("ru").includes(term) ||
      e.username.toLocaleLowerCase("ru").includes(term));
  }, [accounts, query]);
  const page = Math.min(index, Math.max(0, Math.ceil(visible.length / PAGE) - 1));
  return <>
    {(search || !!query || accounts.length > PAGE) && <TextField label="Найти аккаунт" type="search" autoComplete="off"
      disabled={busy} value={query} onChange={(e) => { setQuery(e.target.value); setIndex(0); }} />}
    <Pages count={visible.length} page={page} set={setIndex} />
    {!visible.length && <p role="status" className="settings-line-desc">{query ? "Аккаунтов не найдено" : "Нет доступных аккаунтов с паролем"}</p>}
    {visible.slice(page * PAGE, page * PAGE + PAGE).map(e => {
      const hint = distinguish(e, twins.get(e.id));
      return <button type="button" className="fill-account" key={e.id} disabled={busy} onClick={() => void choose(e, hint)}>
        <span><strong dir="auto">{e.title}</strong><span dir="auto">{e.username || "Без логина"}</span>
          {hint && <small>{hint}</small>}
        </span><ArrowRight aria-hidden size={16}/>
      </button>;
    })}
  </>;
}

export function AutofillSettings({ native }: { native: AutofillBridge }) {
  const [status, setStatus] = useState<AutofillStatus | null>(null);
  const [target, setTarget] = useState<AutofillTarget | null>(null);
  const [bindingIndex, setBindingIndex] = useState(0);
  const [busy, setBusy] = useState(false);
  const alive = useRef(true);
  const session = useStore((s) => s.session);
  useEffect(() => {
    alive.current = true;
    let sequence = 0;
    const refresh = () => {
      const id = ++sequence;
      void native.status().then((value) => {
        if (id === sequence && alive.current) setStatus(value);
      }).catch(() => {
        if (id === sequence && alive.current) setStatus(null);
      });
    };
    refresh();
    const off = platform().onAppState((visible) => { if (visible) refresh(); });
    return () => { alive.current = false; sequence++; off(); };
  }, [native]);
  const apps = session?.local.autofill ?? NO_BINDINGS;
  const entries = session?.doc.entries;
  const bindingPage = Math.min(bindingIndex, Math.max(0, Math.ceil(apps.length / PAGE) - 1));
  const labels = useMemo(() => bindingLabels(apps, entries), [entries, apps]);
  const { mismatch, available } = useMemo(() => {
    if (!target || !entries) return { mismatch: false, available: [] };
    const paired = new Set<string>();
    for (const binding of apps) {
      if (binding.packageName !== target.packageName) continue;
      if (binding.signer !== target.signer) return { mismatch: true, available: [] };
      paired.add(binding.entryId);
    }
    return { mismatch: false, available: entries.filter(e => isLogin(e) && !paired.has(e.id)) };
  }, [target, entries, apps]);
  if (!session) return null;
  const current = () => alive.current && useStore.getState().session?.key === session.key;
  const report = (e: unknown) => { if (current()) toast(errorText(e), "error"); };

  async function select() {
    setBusy(true);
    try {
      const app = await native.selectTarget();
      if (app.packageName && current()) setTarget(app as AutofillTarget);
    } catch (e) { report(e); } finally { setBusy(false); }
  }

  async function link(entry: Entry, hint: string) {
    if (busy || !target || mismatch || !current()) return;
    const app = target;
    const confirm = await ask({
      title: "Разрешить автозаполнение?",
      body: <>
        <div className="fill-confirm">
          <strong dir="auto">{entry.title}</strong>
          <span>Логин: <bdi>{entry.username || "не указан"}</bdi></span>
          {hint && <small>{hint}</small>}
          <code dir="ltr">{app.packageName}</code>
        </div>
        Проверьте издателя и имя пакета. Pandora запомнит подпись только на этом телефоне.
        Для заполнения нужно будет войти и выбрать аккаунт.
      </>,
      confirm: "Связать",
    });
    if (confirm === null || !current()) return;
    setBusy(true);
    try {
      await changeAutofillBinding({ add: app, expected: entry });
      if (!current()) return;
      setTarget(null);
      toast("Аккаунт связан с приложением");
    } catch (e) { report(e); } finally { setBusy(false); }
  }

  async function remove(binding: AutofillBinding) {
    setBusy(true);
    try { await changeAutofillBinding({ remove: binding }); if (current()) toast("Связь удалена"); }
    catch (e) { report(e); } finally { setBusy(false); }
  }

  return <div className="fill-setup">
    <p className="settings-line-desc">Только для выбранных приложений. Pandora проверяет пакет и подпись, затем запрашивает мастер-пароль. В буфер обмена ничего не попадает. Веб-формы не поддерживаются.</p>
    {status?.supported ? <div className="btn-row">
      {status.enabled ? <span className="fill-active"><Check size={16} /> Включено в Android</span> :
        <Button onClick={() => void native.enable().catch(report)}>Включить в Android</Button>}
      <Button tone="primary" busy={busy} onClick={() => void select()}>Связать приложение</Button>
    </div> : status ? <p role="status">Android не разрешает системное автозаполнение на этом устройстве.</p> : null}
    <Pages count={apps.length} page={bindingPage} set={setBindingIndex} />
    {apps.slice(bindingPage * PAGE, bindingPage * PAGE + PAGE).map((b) => {
      const { title, hint } = labels.get(b) ?? {title:"Аккаунт недоступен", hint:""};
      return <div className="fill-binding" key={b.packageName + ":" + b.entryId}>
        <div><strong dir="auto">{title}</strong>{hint && <small dir="auto">{hint}</small>}
          <code dir="ltr">{b.packageName}</code></div>
        <IconButton label={"Убрать связь с " + b.packageName + ": " + title + (hint ? " · " + hint : "")} disabled={busy} onClick={() => void remove(b)}><X size={17} /></IconButton>
      </div>;
    })}
    {target && <Sheet open busy={busy} title="Связать с аккаунтом" onClose={() => setTarget(null)}>
      <div className="fill-options">
        <Target target={target}/>
        {mismatch ? <p role="alert" className="field-error">У этого приложения другая подпись. Проверьте источник установки. Прежняя связь не будет заменена.</p> :
          <AccountList search accounts={available} choose={link} busy={busy} />}
      </div>
    </Sheet>}
  </div>;
}

export function AutofillAuth({ native, target }: { native: AutofillBridge; target: AutofillTarget }) {
  const [accounts, setAccounts] = useState<AutofillAccount[] | null>(null);
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const ended = useRef(false);
  const [closed, setClosed] = useState(false);
  const close = useCallback(() => {
    if (ended.current) return;
    ended.current = true;
    cancelDerivations();
    setPassword("");
    setAccounts(null);
    setClosed(true);
    void Promise.resolve(native.cancel()).catch(() => undefined);
  }, [native]);

  useEffect(() => {
    ended.current = false;
    const onHidden = () => { if (document.hidden) close(); };
    const deadline = setTimeout(close, 90_000);
    document.addEventListener("visibilitychange", onHidden);
    return () => {
      ended.current = true;
      clearTimeout(deadline);
      document.removeEventListener("visibilitychange", onHidden);
    };
  }, [close]);

  async function unlock() {
    if (busy || !password || ended.current) return;
    setBusy(true);
    setError(null);
    try {
      const { text } = await native.readSnapshot();
      if (ended.current) return;
      const choices = await unlockAccounts(text, password, target);
      if (!ended.current) setAccounts(choices);
    } catch (e) { if (!ended.current) setError(errorText(e)); }
    finally { if (!ended.current) { setPassword(""); setBusy(false); } }
  }

  async function choose(account: AutofillAccount) {
    if (busy || ended.current) return;
    setBusy(true);
    setAccounts([]);
    try {
      await native.complete({ username: account.username, password: account.password });
      ended.current = true;
      setClosed(true);
    } catch (e) {
      if (!ended.current) { setError(errorText(e)); setBusy(false); }
    }
  }

  if (closed) return <AuthLayout><p role="status">Запрос автозаполнения завершён</p></AuthLayout>;
  return <AuthLayout>
    <h1>Автозаполнение</h1>
    <Target target={target} />
    {accounts === null ?
      <form className="auth-form" onSubmit={(e) => { e.preventDefault(); void unlock(); }}>
        <SecretField autoFocus autoComplete="off" label="Мастер-пароль" value={password}
          disabled={busy} onChange={(e) => setPassword(e.target.value)} error={error} />
        <Button tone="primary" type="submit" block busy={busy} disabled={!password}>Показать аккаунты</Button>
      </form> :
      <div className="fill-options">
        {error && <p className="field-error" role="alert">{error}</p>}
        {!error && !busy && !accounts.length && <p>Нет связанных аккаунтов. В Pandora откройте Настройки → Автозаполнение и выберите это приложение.</p>}
        {!!accounts.length && <p className="auth-lead">Выберите аккаунт. Логин и пароль будут переданы только этому приложению.</p>}
        {!!accounts.length && <AccountList accounts={accounts} choose={choose} busy={busy} />}
      </div>}
    <Button tone="ghost" block onClick={close}>Отмена</Button>
  </AuthLayout>;
}
