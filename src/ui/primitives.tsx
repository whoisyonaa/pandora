import { Check, Copy, Eye, EyeOff, KeyRound, Loader2 } from "lucide-react";
import { forwardRef, useId, useState, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode } from "react";
import { hueFor, monogram } from "../core/icon";
import { estimateStrength } from "../core/strength";

type Tone = "primary" | "secondary" | "ghost" | "danger";

export const Button = forwardRef<HTMLButtonElement, ButtonHTMLAttributes<HTMLButtonElement> & { tone?: Tone; busy?: boolean; icon?: ReactNode; block?: boolean }>(
  function Button({ tone = "secondary", busy, icon, block, className = "", children, disabled, ...rest }, ref) {
    return (
      <button ref={ref} className={`btn btn-${tone}${block ? " btn-block" : ""} ${className}`} disabled={disabled || busy} aria-busy={busy || undefined} {...rest}>
        {busy ? <Loader2 className="spin" size={16} aria-hidden /> : icon}
        {children && <span>{children}</span>}
      </button>
    );
  },
);

export const IconButton = forwardRef<HTMLButtonElement, ButtonHTMLAttributes<HTMLButtonElement> & { label: string; active?: boolean }>(function IconButton(
  { label, active, className = "", children, ...rest },
  ref,
) {
  return (
    <button ref={ref} className={`icon-btn${active ? " is-active" : ""} ${className}`} aria-label={label} title={label} {...rest}>
      {children}
    </button>
  );
});

type FieldProps = InputHTMLAttributes<HTMLInputElement> & { label: string; hint?: ReactNode; error?: string | null; trailing?: ReactNode; mono?: boolean };

export const TextField = forwardRef<HTMLInputElement, FieldProps>(function TextField({ label, hint, error, trailing, mono, className = "", id, ...rest }, ref) {
  const auto = useId();
  const fid = id ?? auto;
  return (
    <div className={`field ${error ? "has-error" : ""} ${className}`}>
      <label htmlFor={fid}>{label}</label>
      <div className="field-control">
        <input ref={ref} id={fid} className={mono ? "mono" : undefined} aria-invalid={Boolean(error) || undefined} aria-describedby={hint || error ? `${fid}-d` : undefined} {...rest} />
        {trailing && <div className="field-trailing">{trailing}</div>}
      </div>
      {(error || hint) && (
        <div id={`${fid}-d`} className={error ? "field-error" : "field-hint"} role={error ? "alert" : undefined}>
          {error || hint}
        </div>
      )}
    </div>
  );
});

export const SecretField = forwardRef<HTMLInputElement, FieldProps & { extra?: ReactNode }>(function SecretField({ extra, ...props }, ref) {
  const [shown, setShown] = useState(false);
  return (
    <TextField
      ref={ref}
      {...props}
      type={shown ? "text" : "password"}
      mono={shown}
      spellCheck={false}
      autoCapitalize="off"
      autoCorrect="off"
      trailing={
        <>
          {extra}
          <IconButton type="button" label={shown ? "Скрыть" : "Показать"} onClick={() => setShown((v) => !v)}>
            {shown ? <EyeOff size={18} /> : <Eye size={18} />}
          </IconButton>
        </>
      }
    />
  );
});

export function Switch({ checked, onChange, label, description, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; description?: string; disabled?: boolean }) {
  const id = useId();
  return (
    <label className={`switch-row${disabled ? " is-disabled" : ""}`} htmlFor={id}>
      <span className="switch-text">
        <span className="switch-label">{label}</span>
        {description && <span className="switch-desc">{description}</span>}
      </span>
      <input id={id} type="checkbox" role="switch" className="switch" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
    </label>
  );
}

export function Segmented<T extends string>({ value, options, onChange, label }: { value: T; options: { value: T; label: string }[]; onChange: (v: T) => void; label: string }) {
  return (
    <div className="segmented" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" role="radio" aria-checked={value === o.value} className={value === o.value ? "is-on" : ""} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function EntryIcon({ title, url, icon, size = 40 }: { title: string; url: string; icon: string | null; size?: number }) {
  const style = { width: size, height: size, ["--hue" as string]: hueFor((url || title).toLowerCase()), fontSize: Math.round(size * 0.42) };
  if (icon) return <img className="entry-icon" src={icon} alt="" style={style} draggable={false} />;
  if (!title.trim() && !url.trim()) {
    return (
      <span className="entry-icon is-blank" style={style} aria-hidden>
        <KeyRound size={Math.round(size * 0.45)} />
      </span>
    );
  }
  return (
    <span className="entry-icon is-mono" style={style} aria-hidden>
      {monogram(title, url)}
    </span>
  );
}

export function StrengthMeter({ password, compact }: { password: string; compact?: boolean }) {
  const s = estimateStrength(password);
  if (!password) return null;
  return (
    <div className={`strength s${s.score}${compact ? " is-compact" : ""}`} aria-label={`Надёжность: ${s.label}`}>
      <div className="strength-bar">
        {[0, 1, 2, 3].map((i) => (
          <span key={i} className={i < Math.max(1, s.score) ? "on" : ""} />
        ))}
      </div>
      {!compact && (
        <span className="strength-label">
          {s.label}
          {s.hint && <span className="strength-hint"> · {s.hint}</span>}
        </span>
      )}
    </div>
  );
}

/** Password with digits and symbols tinted, so 0/O and l/1 are easy to tell apart when read aloud or retyped. */
export function PasswordText({ value }: { value: string }) {
  return (
    <span className="pw-text">
      {Array.from(value).map((ch, i) => (
        <span key={i} className={/\d/.test(ch) ? "pw-d" : /[A-Za-zА-Яа-яЁё]/.test(ch) ? undefined : "pw-s"}>
          {ch}
        </span>
      ))}
    </span>
  );
}

export function CopyButton({ onCopy, label }: { onCopy: () => void; label: string }) {
  const [done, setDone] = useState(false);
  return (
    <IconButton
      label={label}
      className="copy-btn"
      onClick={(e) => {
        e.stopPropagation();
        onCopy();
        setDone(true);
        setTimeout(() => setDone(false), 1200);
      }}
    >
      {done ? <Check size={17} /> : <Copy size={17} />}
    </IconButton>
  );
}

export function Empty({ icon, title, children, action }: { icon: ReactNode; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty">
      <div className="empty-icon">{icon}</div>
      <h3>{title}</h3>
      {children && <p>{children}</p>}
      {action}
    </div>
  );
}

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="kbd">{children}</kbd>;
}
