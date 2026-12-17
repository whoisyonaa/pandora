import { CheckCircle2, Copy, Eye, EyeOff, Plus } from "lucide-react";
import { useState } from "react";
import { commitDoc, copySecret, errorText, toast } from "../../app/store";
import { appendCodes, markCodeUsed } from "../../core/features";
import type { BackupCode, Entry } from "../../core/types";
import { deviceId } from "../../platform";
import { ask } from "../dialogs";
import { useTransientReveal } from "../hooks";
import { Button, IconButton } from "../primitives";
import { Sheet } from "../Sheet";

export function CodeEditor({ codes, set }: { codes?: BackupCode[]; set: (codes: BackupCode[]) => void }) {
  const [open, setOpen] = useState(false);
  const [source, setSource] = useState("");
  const [error, setError] = useState("");
  const [visible, reveal] = useTransientReveal(!open);
  const close = () => { setOpen(false); setSource(""); setError(""); reveal(false); };
  const apply = () => {
    try { set(appendCodes(codes, source)); close(); }
    catch (e) { setError(errorText(e)); }
  };
  return <div className="code-editor">
    <div className="code-copy"><strong>Резервные коды 2FA</strong>
      <small>{codes?.length ? "Осталось " + codes.filter((c) => !c.usedAt).length + " из " + codes.length : "Одноразовые коды для восстановления доступа"}</small>
    </div>
    <Button type="button" icon={<Plus size={16} />} onClick={() => setOpen(true)}>Добавить коды</Button>
    {open && <Sheet open title="Добавить резервные коды" size="small" onClose={close}>
      <div className="dialog-form">
        <p className="dialog-body">По одному коду в строке. После сохранения записи коды будут скрыты.</p>
        <div className="field"><label htmlFor="new-backup-codes">Коды</label>
          <textarea id="new-backup-codes" className={visible ? "mono" : "mono masked-codes"} rows={6} autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false}
            value={source} onChange={(e) => { setSource(e.target.value); setError(""); }} />
        </div>
        <Button tone="ghost" type="button" icon={visible ? <EyeOff size={16} /> : <Eye size={16} />} onClick={() => reveal(!visible)}>{visible ? "Скрыть коды" : "Показать коды"}</Button>
        {error && <p className="field-error" role="alert">{error}</p>}
        <Button block type="button" tone="primary" disabled={!source.trim()} onClick={apply}>Добавить в запись</Button>
      </div>
    </Sheet>}
  </div>;
}

export function CodeList({ entry, shown, setShown }: {
  entry: Entry;
  shown: string | null;
  setShown: (id: string | null) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const codes = entry.backupCodes ?? [];
  if (!codes.length || entry.deletedAt) return null;
  const use = async (code: BackupCode, index: number) => {
    setShown(null);
    const ok = await ask({
      title: "Код №" + (index + 1) + " использован?",
      body: "Он больше не будет предлагаться. После синхронизации отметка появится и на других устройствах.",
      confirm: "Отметить использованным", cancel: "Отмена",
      run: () => commitDoc((doc) => markCodeUsed(doc, entry.id, code.id, deviceId())),
    });
    if (ok !== null) toast("Код отмечен как использованный");
  };
  return <section className="code-list">
    <button type="button" className="code-head" aria-expanded={expanded} onClick={() => { setShown(null); setExpanded(!expanded); }}>
      <span>Резервные коды 2FA</span><small>{codes.filter((c) => !c.usedAt).length} из {codes.length} · {expanded ? "Свернуть" : "Раскрыть"}</small>
    </button>
    {expanded && codes.map((code, index) => <div className="code-item" key={code.id}>
      <span className="meta-label">{String(index+1).padStart(2, "0")}</span>
      {code.usedAt ? <span className="fine-print">Использован · {new Date(code.usedAt).toLocaleDateString("ru")}</span> :
        <>
          <span className="mono">{shown === code.id ? code.value : "•••• ••••"}</span>
          <div className="code-actions">
            <IconButton label={(shown === code.id ? "Скрыть код " : "Показать код ") + (index+1)} onClick={() => setShown(shown === code.id ? null : code.id)}>
              {shown === code.id ? <EyeOff size={16} /> : <Eye size={16} />}
            </IconButton>
            <IconButton label={"Скопировать код " + (index+1)} onClick={() => void copySecret(entry, code.value, "Код", code.id)}><Copy size={16} /></IconButton>
            <IconButton label={"Отметить код " + (index+1) + " использованным"} onClick={() => void use(code, index)}><CheckCircle2 size={16} /></IconButton>
          </div>
        </>}
    </div>)}
  </section>;
}
