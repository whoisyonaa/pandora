import { Check, Globe } from "lucide-react";
import { useMemo, useState } from "react";
import { exactHost } from "../core/icon";
import type { DomainRule } from "../core/types";
import { PAGE, Pages } from "./Pages";
import { TextField } from "./primitives";
import { Sheet } from "./Sheet";

/** Keep the full domain list out of the regular generator until requested. */
export function RulePicker({ rules, selected, onClose, onPick }: {
  rules: DomainRule[]; selected: string; onClose: () => void; onPick: (host: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [requested, setPage] = useState(0);
  const hosts = useMemo(() => rules.filter(r => !r.deletedAt && exactHost(r.id) === r.id).map(r => r.id).sort(), [rules]);
  const needle = query.trim().toLowerCase();
  const normalized = needle ? exactHost(needle) : "";
  const rows = needle ? hosts.filter(h => h.includes(needle) || (normalized && h.includes(normalized))) : hosts;
  const page = Math.max(0, Math.min(requested, Math.ceil(rows.length / PAGE) - 1));
  return <Sheet open title="Сохранённые правила" size="small" onClose={onClose}>
    <TextField type="search" label="Найти домен" autoFocus autoComplete="off" autoCapitalize="off"
      spellCheck={false} value={query} onChange={e => { setQuery(e.target.value); setPage(0); }} />
    <Pages count={rows.length} page={page} set={setPage}/>
    <div className="pick-list" role="group" aria-label="Домены">
      {rows.slice(page * PAGE, page * PAGE + PAGE).map(host => (
        <button type="button" key={host} className="pick-item" aria-pressed={selected === host} onClick={() => onPick(host)}>
          <Globe size={17}/><span>{host}</span>
          {selected === host && <Check size={17} className="pick-check"/>}
        </button>
      ))}
      {!rows.length && <p role="status" className="fine-print">Такого правила нет</p>}
    </div>
  </Sheet>;
}
