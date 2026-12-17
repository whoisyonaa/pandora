import { useRef, useState, type ReactNode } from "react";
import { create } from "zustand";
import { Button, SecretField, TextField } from "./primitives";
import { Sheet } from "./Sheet";

type Ask = {
  id: number;
  title: string;
  body?: ReactNode;
  confirm: string;
  cancel?: string;
  danger?: boolean;
  input?: { label: string; secret?: boolean; initial?: string; placeholder?: string; validate?: (v: string) => string | null };
  run?: (value: string) => Promise<void>;
  resolve: (value: string | null) => void;
};

const useDialogs = create<{ current: Ask | null }>(() => ({ current: null }));
let sequence = 0;
let running: Ask | null = null;

/** Only one confirmation can own an action, even during rapid navigation. */
export function ask(opts: Omit<Ask, "resolve" | "id">): Promise<string | null> {
  if (running) return Promise.resolve(null);
  return new Promise((resolve) => {
    useDialogs.getState().current?.resolve(null);
    useDialogs.setState({ current: { ...opts, id: ++sequence, resolve } });
  });
}

export const dialogOpen = () => useDialogs.getState().current !== null;
export function closeDialog(force = false) {
  const cur = useDialogs.getState().current;
  if (!cur) return false;
  if (!force && running === cur) return true;
  running = null;
  cur.resolve(null);
  useDialogs.setState({ current: null });
  return true;
}

export function DialogHost() {
  const cur = useDialogs((s) => s.current);
  return cur ? <Prompt key={cur.id} cur={cur} /> : null;
}

function Prompt({ cur }: { cur: Ask }) {
  const [value, setValue] = useState(cur.input?.initial ?? "");
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const done = (v: string | null) => {
    if (useDialogs.getState().current !== cur || running === cur) return;
    cur.resolve(v);
    useDialogs.setState({ current: null });
  };
  const submit = async () => {
    if (useDialogs.getState().current !== cur || running) return;
    const v = cur.input ? value : "";
    const problem = cur.input?.validate?.(v) ?? null;
    if (problem) {
      setError(problem);
      inputRef.current?.focus();
      return;
    }
    if (cur.run) {
      running = cur;
      if (cur.input?.secret) setValue("");
      setBusy(true);
      try { await cur.run(v); }
      catch (e) {
        setBusy(false);
        if (cur.input?.secret) setAttempt((n) => n + 1);
        setError(e instanceof Error ? e.message : "Ошибка");
        return;
      } finally {
        if (running === cur) running = null;
      }
    }
    done(v);
  };
  const Field = cur.input?.secret ? SecretField : TextField;
  return (
    <Sheet open busy={busy} onClose={() => done(null)} title={cur.title} size="small">
      <form
        className="dialog-form"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        {cur.body && <div className="dialog-body">{cur.body}</div>}
        {cur.input && (
          <Field
            key={attempt}
            ref={inputRef}
            autoFocus
            label={cur.input.label}
            placeholder={cur.input.placeholder}
            disabled={busy}
            autoComplete="off"
            value={value}
            error={error}
            onChange={(e) => {
              setValue(e.target.value);
              setError(null);
            }}
          />
        )}
        {!cur.input && error && <p className="field-error" role="alert">{error}</p>}
        <div className="dialog-actions">
          <Button type="button" tone="ghost" onClick={() => done(null)} disabled={busy}>
            {cur.cancel ?? "Отмена"}
          </Button>
          <Button type="submit" tone={cur.danger ? "danger" : "primary"} busy={busy} autoFocus={!cur.input}>
            {cur.confirm}
          </Button>
        </div>
      </form>
    </Sheet>
  );
}
