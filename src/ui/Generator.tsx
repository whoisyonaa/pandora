import { reviewedCopy } from "../content/reviewedCopy";
import { Copy, ListFilter, RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";
import { commitDoc, copySecret, errorText, toast, useStore } from "../app/store";
import { ruleFor, saveRule } from "../core/features";
import { exactHost } from "../core/icon";
import { deviceId } from "../platform";
import {
  DEFAULT_PASSPHRASE,
  DEFAULT_PASSWORD,
  generatePassphrase,
  generatePassword,
  validPasswordOptions,
  validPassphraseOptions,
  passphraseEntropy,
  passwordEntropy,
  type GeneratorMode,
  type PassphraseOptions,
  type PasswordOptions,
} from "../core/generator";
import { Button, IconButton, PasswordText, Segmented, Switch, TextField } from "./primitives";
import { RulePicker } from "./RulePicker";

const KEY = "pandora.generator.v2";
type Saved = { mode: GeneratorMode; password: PasswordOptions; passphrase: PassphraseOptions };

const defaults = (): Saved => ({ mode: "password", password: DEFAULT_PASSWORD, passphrase: DEFAULT_PASSPHRASE });

function load(): Saved {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "null") as Saved | null;
    if (!v || !["password", "passphrase"].includes(v.mode)) return defaults();
    const { length, lower, upper, digits, symbols, avoidAmbiguous } = v.password;
    const { words, separator, capitalize, includeNumber } = v.passphrase;
    const password = { length, lower, upper, digits, symbols, avoidAmbiguous };
    const passphrase = { words, separator, capitalize, includeNumber };
    if (!validPasswordOptions(password) || !validPassphraseOptions(passphrase)) return defaults();
    // Only explicitly supported, site-independent settings can live outside the vault.
    return { mode: v.mode, password, passphrase };
  } catch { return defaults(); }
}

function forRule(rule: PasswordOptions | undefined): Saved {
  const base = load();
  if (!rule) return base;
  return validPasswordOptions(rule) ? { ...base, mode:"password", password:rule } : defaults();
}

function ruleStamp(o: PasswordOptions | undefined) {
  return o ? JSON.stringify([o.length, o.lower, o.upper, o.digits, o.symbols, o.avoidAmbiguous, o.allowedSymbols]) : "";
}
const make = (o: Saved) => o.mode === "password"
  ? validPasswordOptions(o.password) ? generatePassword(o.password) : ""
  : generatePassphrase(o.passphrase);

/** Standalone generator, also embedded in the entry editor (onUse). */
export function Generator({ onUse, compact, website }: { onUse?: (value: string) => void; compact?: boolean; website?: string }) {
  const [address, setAddress] = useState("");
  const [picking, setPicking] = useState(false);
  const rules = useStore(s => website === undefined ? s.session?.doc.generatorRules : undefined);
  const count = rules?.reduce((n, rule) => n + Number(!rule.deletedAt), 0) ?? 0;
  const host = exactHost(website ?? address);
  const global = !website && !address.trim();
  return (
    <div className={`generator${compact ? " is-compact" : ""}`}>
      {website === undefined && <TextField label="Правило для сайта" type="text" inputMode="url" placeholder="Домен · необязательно" spellCheck={false}
        autoCapitalize="off" autoComplete="off" value={address} onChange={(e) => setAddress(e.target.value)}
        trailing={count ? <IconButton label={"Сохранённые правила: " + count} aria-haspopup="dialog" onClick={() => setPicking(true)}>
          <ListFilter size={18}/>
        </IconButton> : undefined} />}
      {picking && rules && <RulePicker selected={host} rules={rules} onClose={() => setPicking(false)}
        onPick={next => { setAddress(next); setPicking(false); }} />}
      {!host && !global && <p className="field-error" role="status">Проверьте адрес. Правило для сайта не применено</p>}
      <GeneratorBody key={host ? "site:" + host : global ? "global" : "invalid"} host={host} remember={global} onUse={onUse} />
    </div>
  );
}

function GeneratorBody({ host, remember, onUse }: { host: string; remember: boolean; onUse?: (value: string) => void }) {
  const stored = useStore((s) => s.session && host ? ruleFor(s.session.doc, host) : undefined);
  const incoming = ruleStamp(stored);
  const [accepted, setAccepted] = useState(incoming);
  const [opts, update] = useState<Saved>(() => forRule(stored));
  const [value, setValue] = useState(() => make(opts));
  const setOpts = (next: Saved | ((old: Saved) => Saved)) => {
    const settings = typeof next === "function" ? next(opts) : next;
    update(settings);
    setValue(make(settings));
  };
  const [edited, setEdited] = useState(false);
  const [error, setError] = useState("");
  const [symbolError, setSymbolError] = useState("");
  const [busy, setBusy] = useState(false);
  const conflict = incoming !== accepted && edited && incoming !== ruleStamp(opts.password);
  const invalid = !!stored && !validPasswordOptions(stored);
  const incomplete = opts.mode === "password" && !validPasswordOptions(opts.password);
  const invalidInput = opts.mode === "password" && (!!symbolError || incomplete);
  const blocked = invalidInput || busy || conflict || (invalid && !edited && opts.mode === "password");
  const applyLatest = () => {
    setOpts(forRule(stored));
    setAccepted(incoming);
    setEdited(false);
    setSymbolError("");
    setError("");
  };
  useEffect(() => {
    if (incoming === accepted || conflict || busy) return;
    if (incoming !== ruleStamp(opts.password)) setOpts(forRule(stored));
    setAccepted(incoming);
    setEdited(false);
    setSymbolError("");
    setError("");
  }, [accepted, incoming, stored, conflict, busy, opts.password]);
  useEffect(() => {
    if (remember) {
      try { localStorage.setItem(KEY, JSON.stringify(opts)); } catch { /* private storage unavailable */ }
    }
  }, [opts, remember]);

  const persist = async (remove = false) => {
    if (conflict || busy || (!remove && invalidInput)) return;
    setBusy(true);
    setError("");
    try {
      await commitDoc((doc) => {
        if (ruleStamp(ruleFor(doc, host)) !== accepted) throw new Error("Правило изменилось. Примените новую версию");
        return saveRule(doc, host, remove ? null : opts.password, deviceId());
      });
      setAccepted(remove ? "" : ruleStamp(opts.password));
      setEdited(false);
      if (remove) { setSymbolError(""); setOpts(load()); }
      toast(remove ? "Правило удалено" : "Правило сохранено для " + host);
    } catch (err) { setError(errorText(err)); }
    finally { setBusy(false); }
  };

  const bits = opts.mode === "password" ? passwordEntropy(opts.password) : passphraseEntropy(opts.passphrase);
  const quality = bits >= 100 ? "отлично" : bits >= 75 ? "надёжно" : bits >= 55 ? "средне" : "слабо";
  const setPw = (p: Partial<PasswordOptions>) => {
    const next = { ...opts.password, ...p };
    if (busy) return;
    // A single punctuation mark may be the first keystroke of an allowed
    // pair. Keep it editable but do not generate, copy or persist a result.
    setSymbolError("");
    setError("");
    setEdited(true);
    setOpts({ ...opts, password: next });
  };
  const setPh = (p: Partial<PassphraseOptions>) => setOpts((o) => ({ ...o, passphrase: { ...o.passphrase, ...p } }));
  const classes = (["lower", "upper", "digits", "symbols"] as const).filter((k) => opts.password[k]).length;

  return (
    <>
      {!!host && <div className="gen-domain"><span className="meta-label">{conflict || invalid ? "Проверьте правило" : !stored ? "Домен" : opts.mode === "passphrase" ? "Для паролей" : ruleStamp(opts.password) === incoming ? "Применено правило" : "Правило изменено"}</span><b>{host}</b></div>}
      {conflict && <div className="gen-rule-notice" role="status">
        <p>Правило изменилось на другом устройстве. Ваши настройки остались на экране.</p>
        <Button type="button" onClick={applyLatest}>Применить новую версию</Button>
      </div>}
      {invalid && !edited && <p className="field-error" role="alert">Сохранённое правило неприменимо. Исправьте или удалите его. Сейчас показаны исходные настройки генератора.</p>}
      <div className="gen-output">
        <output className="gen-value" aria-live="off" aria-label="Сгенерированный пароль">
          {value && !invalidInput ? <PasswordText value={value} /> : "—"}
        </output>
        <div className="gen-output-actions">
          <IconButton type="button" disabled={blocked} label="Сгенерировать заново" onClick={() => setValue(make(opts))}>
            <RefreshCw size={18} />
          </IconButton>
          {!onUse && (
            <IconButton label="Скопировать" disabled={blocked} onClick={() => void copySecret(null, value, "Пароль")}>
              <Copy size={18} />
            </IconButton>
          )}
        </div>
      </div>
      <div className="gen-meta">
        {!invalidInput && <span className={`gen-bits b-${quality}`} title="Оценка для случайной генерации">{bits} бит · {quality}</span>}
      </div>
      <Segmented
        label="Тип"
        value={opts.mode}
        onChange={(mode) => { if (!busy) setOpts((o) => ({ ...o, mode })); }}
        options={[
          { value: "password", label: "Символы" },
          { value: "passphrase", label: "Слова" },
        ]}
      />
      {opts.mode === "password" ? (
        <div className="gen-controls">
          <label className="slider">
            <span>
              Длина <b>{opts.password.length}</b>
            </span>
            <input type="range" min={8} max={128} value={opts.password.length} onChange={(e) => setPw({ length: Number(e.target.value) })} />
          </label>
          <Switch label="Строчные буквы" checked={opts.password.lower} disabled={opts.password.lower && classes === 1} onChange={(v) => setPw({ lower: v })} />
          <Switch label="Заглавные буквы" checked={opts.password.upper} disabled={opts.password.upper && classes === 1} onChange={(v) => setPw({ upper: v })} />
          <Switch label="Цифры" checked={opts.password.digits} disabled={opts.password.digits && classes === 1} onChange={(v) => setPw({ digits: v })} />
          <Switch label="Символы !@#" checked={opts.password.symbols} disabled={opts.password.symbols && classes === 1} onChange={(v) => setPw({ symbols: v })} />
          {!!host && opts.password.symbols && <TextField label="Допустимые спецсимволы" placeholder="Стандартный набор" autoComplete="off"
            spellCheck={false} maxLength={64} disabled={busy} value={opts.password.allowedSymbols ?? ""}
            error={symbolError || (incomplete ? "Выберите хотя бы два разных символа. Добавьте знак или включите буквы или цифры." : undefined)}
            onChange={(e) => {
              const input = e.target.value;
              setError("");
              if (input && !/^[!-/:-@\[-`{-~]+$/.test(input)) { setSymbolError("Укажите только знаки пунктуации"); return; }
              if (input && opts.password.avoidAmbiguous && !input.replace(/[|`'"]/g, "")) { setSymbolError("Снимите ограничение на похожие знаки"); return; }
              setPw({ allowedSymbols: input || undefined });
            }} />}
          <Switch label="Без похожих: l 1 I O 0" checked={opts.password.avoidAmbiguous} onChange={(v) => {
            if (v && opts.password.allowedSymbols && !opts.password.allowedSymbols.replace(/[|`'"]/g, "")) {
              setSymbolError("Допустимый набор не должен состоять только из похожих знаков"); return;
            }
            setError(""); setPw({ avoidAmbiguous: v });
          }} />
          {!!host && <div className="reader-actions">
            {stored && <Button type="button" tone="ghost" disabled={busy || conflict} onClick={() => void persist(true)}>Удалить правило</Button>}
            <Button type="button" disabled={invalidInput || busy || conflict} onClick={() => void persist()}>{invalid && !edited ? reviewedCopy.restoreGeneratorDefaults : stored ? "Обновить правило" : "Запомнить правило"}</Button>
          </div>}
          {error && <p className="field-error" role="alert">{error}</p>}
        </div>
      ) : (
        <div className="gen-controls">
          <label className="slider">
            <span>
              Слов <b>{opts.passphrase.words}</b>
            </span>
            <input type="range" min={3} max={12} value={opts.passphrase.words} onChange={(e) => setPh({ words: Number(e.target.value) })} />
          </label>
          <Segmented
            label="Разделитель"
            value={opts.passphrase.separator}
            onChange={(separator) => setPh({ separator })}
            options={[
              { value: "-", label: "–" },
              { value: ".", label: "." },
              { value: "_", label: "_" },
              { value: " ", label: "пробел" },
            ]}
          />
          <Switch label="С заглавной буквы" checked={opts.passphrase.capitalize} onChange={(v) => setPh({ capitalize: v })} />
          <Switch label="Добавить цифру" checked={opts.passphrase.includeNumber} onChange={(v) => setPh({ includeNumber: v })} />
        </div>
      )}
      {onUse && (
        <Button type="button" tone="primary" block disabled={blocked} onClick={() => onUse(value)}>
          Использовать этот пароль
        </Button>
      )}
    </>
  );
}
