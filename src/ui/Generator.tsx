import { Copy, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { copySecret } from "../app/store";
import {
  DEFAULT_PASSPHRASE,
  DEFAULT_PASSWORD,
  generatePassphrase,
  generatePassword,
  passphraseEntropy,
  passwordEntropy,
  type GeneratorMode,
  type PassphraseOptions,
  type PasswordOptions,
} from "../core/generator";
import { Button, IconButton, PasswordText, Segmented, Switch } from "./primitives";

const KEY = "pandora.generator.v2";
type Saved = { mode: GeneratorMode; password: PasswordOptions; passphrase: PassphraseOptions };

function load(): Saved {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "null") as Saved | null;
    if (v?.mode) return { mode: v.mode, password: { ...DEFAULT_PASSWORD, ...v.password }, passphrase: { ...DEFAULT_PASSPHRASE, ...v.passphrase } };
  } catch {
    /* defaults */
  }
  return { mode: "password", password: DEFAULT_PASSWORD, passphrase: DEFAULT_PASSPHRASE };
}

/** Standalone generator, also embedded in the entry editor (onUse). */
export function Generator({ onUse, compact }: { onUse?: (value: string) => void; compact?: boolean }) {
  const [opts, setOpts] = useState<Saved>(load);
  const make = useCallback((o: Saved) => (o.mode === "password" ? generatePassword(o.password) : generatePassphrase(o.passphrase)), []);
  const [value, setValue] = useState(() => make(opts));

  useEffect(() => {
    localStorage.setItem(KEY, JSON.stringify(opts));
    setValue(make(opts));
  }, [opts, make]);

  const bits = opts.mode === "password" ? passwordEntropy(opts.password) : passphraseEntropy(opts.passphrase);
  const quality = bits >= 100 ? "отлично" : bits >= 75 ? "надёжно" : bits >= 55 ? "средне" : "слабо";
  const setPw = (p: Partial<PasswordOptions>) => setOpts((o) => ({ ...o, password: { ...o.password, ...p } }));
  const setPh = (p: Partial<PassphraseOptions>) => setOpts((o) => ({ ...o, passphrase: { ...o.passphrase, ...p } }));
  const classes = (["lower", "upper", "digits", "symbols"] as const).filter((k) => opts.password[k]).length;

  return (
    <div className={`generator${compact ? " is-compact" : ""}`}>
      <div className="gen-output">
        <output className="gen-value" aria-live="polite">
          <PasswordText value={value} />
        </output>
        <div className="gen-output-actions">
          <IconButton label="Сгенерировать заново" onClick={() => setValue(make(opts))}>
            <RefreshCw size={18} />
          </IconButton>
          {!onUse && (
            <IconButton label="Скопировать" onClick={() => void copySecret(null, value, "Пароль")}>
              <Copy size={18} />
            </IconButton>
          )}
        </div>
      </div>
      <div className="gen-meta">
        <span className={`gen-bits b-${quality}`}>{bits} бит · {quality}</span>
      </div>
      <Segmented
        label="Тип"
        value={opts.mode}
        onChange={(mode) => setOpts((o) => ({ ...o, mode }))}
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
            <input type="range" min={8} max={64} value={opts.password.length} onChange={(e) => setPw({ length: Number(e.target.value) })} />
          </label>
          <Switch label="Строчные буквы" checked={opts.password.lower} disabled={opts.password.lower && classes === 1} onChange={(v) => setPw({ lower: v })} />
          <Switch label="Заглавные буквы" checked={opts.password.upper} disabled={opts.password.upper && classes === 1} onChange={(v) => setPw({ upper: v })} />
          <Switch label="Цифры" checked={opts.password.digits} disabled={opts.password.digits && classes === 1} onChange={(v) => setPw({ digits: v })} />
          <Switch label="Символы !@#" checked={opts.password.symbols} disabled={opts.password.symbols && classes === 1} onChange={(v) => setPw({ symbols: v })} />
          <Switch label="Без похожих: l 1 I O 0" checked={opts.password.avoidAmbiguous} onChange={(v) => setPw({ avoidAmbiguous: v })} />
        </div>
      ) : (
        <div className="gen-controls">
          <label className="slider">
            <span>
              Слов <b>{opts.passphrase.words}</b>
            </span>
            <input type="range" min={3} max={10} value={opts.passphrase.words} onChange={(e) => setPh({ words: Number(e.target.value) })} />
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
        <Button tone="primary" block onClick={() => onUse(value)}>
          Использовать этот пароль
        </Button>
      )}
    </div>
  );
}
