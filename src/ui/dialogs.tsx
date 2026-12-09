import { useEffect, useRef, useState, type ReactNode } from "react";
import { create } from "zustand";
import { Button, SecretField, TextField } from "./primitives";
import { Sheet } from "./Sheet";

type Ask = {
  title: string;
  body?: ReactNode;
  confirm: string;
  cancel?: string;
  danger?: boolean;
  input?: { label: string; secret?: boolean; initial?: string; placeholder?: string; validate?: (v: string) => string | null };
  /** Async work run on confirm. Errors are shown in the dialog and keep it open. */
  run?: (value: string) => Promise<void>;
  resolve: (value: string | null) => void;
};

const useDialogs = create<{ current: Ask | null }>(() => ({ current: null }));

/** Promise-based confirm/prompt. Resolves with the entered text ("" for a plain confirm) or null if cancelled. */
export function ask(opts: Omit<Ask, "resolve">): Promise<string | null> {
  return new Promise((resolve) => {
    useDialogs.getState().current?.resolve(null);
    useDialogs.setState({ current: { ...opts, resolve } });
  });
}

export const dialogOpen = () => useDialogs.getState().current !== null;
export function closeDialog() {
  const cur = useDialogs.getState().current;
  if (!cur) return false;
  cur.resolve(null);
  useDialogs.setState({ current: null });
  return true;
}

export function DialogHost() {
  const cur = useDialogs((s) => s.current);
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setValue(cur?.input?.initial ?? "");
    setError(null);
    setBusy(false);
  }, [cur]);

  if (!cur) return null;
  const done = (v: string | null) => {
    cur.resolve(v);
    useDialogs.setState({ current: null });
  };
  const submit = async () => {
    const v = cur.input ? value : "";
    const problem = cur.input?.validate?.(v) ?? null;
    if (problem) {
      setError(problem);
      inputRef.current?.focus();
      return;
    }
    if (cur.run) {
      setBusy(true);
      try {
        await cur.run(v);
      } catch (e) {
        setBusy(false);
        setError(e instanceof Error ? e.message : "Ошибка");
        return;
      }
    }
    done(v);
  };
  const Field = cur.input?.secret ? SecretField : TextField;
  return (
    <Sheet open onClose={() => !busy && done(null)} title={cur.title} size="small">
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
            ref={inputRef}
            autoFocus
            label={cur.input.label}
            placeholder={cur.input.placeholder}
            value={value}
            error={error}
            onChange={(e) => {
              setValue(e.target.value);
              setError(null);
            }}
          />
        )}
        {!cur.input && error && <p className="field-error">{error}</p>}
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
