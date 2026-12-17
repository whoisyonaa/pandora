import { reviewedCopy } from "../content/reviewedCopy";
import { NO_ENTRIES } from "./shared";
import { AlertTriangle, Clock, Copy as CopyIcon, Globe, ShieldCheck } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import { useStore } from "../app/store";
import { auditEntries, type AuditReport } from "../core/audit";
import { estimateStrength } from "../core/strength";
import type { Entry } from "../core/types";
import { plural } from "./hooks";
import { EntryIcon, Empty } from "./primitives";
import { PAGE, Pages } from "./Pages";

type Group = "weak" | "reused" | "old" | "insecure";
type Open = { onOpen: (e: Entry) => void };

export function Health({ onOpen }: Open) {
  const entries = useStore((s) => s.session?.doc.entries ?? NO_ENTRIES);
  const report = useMemo(() => auditEntries(entries), [entries]);
  const [open, setOpen] = useState<Group | null>(null);
  const score = report.total ? Math.round(((report.total - report.issues) / report.total) * 100) : 100;

  if (!report.total) {
    return (
      <div className="health">
        <Empty icon={<ShieldCheck size={28} />} title="Проверять пока нечего">
          Добавьте записи с паролями, и здесь появится их проверка.
        </Empty>
      </div>
    );
  }
  const groups: { id: Group; title: string; icon: ReactNode; count: number; text: string }[] = [
    {
      id: "reused", title: "Повторяются", icon: <CopyIcon size={18} />,
      count: report.reused.reduce((n, g) => n + g.length, 0),
      text: reviewedCopy.reusedPasswords,
    },
    {
      id: "weak", title: "Слабые", icon: <AlertTriangle size={18} />, count: report.weak.length,
      text: "По локальной оценке пароль короткий или предсказуемый.",
    },
    {
      id: "old", title: "Давно не менялись", icon: <Clock size={18} />, count: report.old.length,
      text: "Старше года. Проверьте, актуальны ли эти записи.",
    },
    {
      id: "insecure", title: "Без HTTPS", icon: <Globe size={18} />, count: report.insecure.length,
      text: "Адрес начинается с http://. Проверьте, есть ли у сайта защищённая версия.",
    },
  ];

  return (
    <div className="health">
      <section className="health-hero">
        <div className={`health-ring ${score >= 90 ? "good" : score >= 60 ? "mid" : "bad"}`} style={{ ["--p" as string]: score }}>
          <span aria-label={"Без замечаний: " + score + "%"}>{score}</span>
        </div>
        <div>
          <h2>{report.issues ? `${report.issues} ${plural(report.issues, "запись требует", "записи требуют", "записей требуют")} внимания` : "Всё в порядке"}</h2>
          <p>Проверено {report.total} {plural(report.total, "пароль", "пароля", "паролей")}. Проверка идёт только на устройстве, пароли никуда не отправляются.</p>
        </div>
      </section>
      {groups.map((g) => (
        <section key={g.id} className={`health-group${g.count ? "" : " is-clear"}`}>
          <button className="health-group-head" aria-expanded={open === g.id && !!g.count} disabled={!g.count} onClick={() => setOpen(open === g.id ? null : g.id)}>
            <span className="health-icon">{g.icon}</span>
            <span className="health-text">
              <span className="health-title">{g.title}</span>
              <span className="health-desc">{g.count ? g.text : "Не найдено"}</span>
            </span>
            <span className="health-count">{g.count}</span>
          </button>
          {open === g.id && g.count > 0 && <Details group={g.id} count={g.count} report={report} onOpen={onOpen} />}
        </section>
      ))}
    </div>
  );
}

function Details({ group, count, report, onOpen }: { group: Group; count: number; report: AuditReport } & Open) {
  const [requested, setPage] = useState(0);
  const page = Math.min(requested, Math.ceil(count / PAGE) - 1);
  const start = page * PAGE;
  const stop = start + PAGE;
  const rows: ReactNode[] = [];
  if (group !== "reused") {
    for (const e of report[group].slice(start, stop)) {
      const note = group === "weak" ? estimateStrength(e.password).hint ?? undefined : undefined;
      rows.push(<Item key={e.id} entry={e} onOpen={onOpen} note={note} />);
    }
  } else {
    let offset = 0;
    for (const [i, items] of report.reused.entries()) {
      if (offset >= stop) break;
      const from = Math.max(0, start - offset);
      const to = Math.min(items.length, stop - offset);
      if (from < to) rows.push(
        <div key={i} className="health-cluster">
          <div className="health-cluster-head">
            Группа {i + 1} · Один пароль для {items.length} {plural(items.length, "сайта", "сайтов", "сайтов")}
            {(from > 0 || to < items.length) && <> · {from + 1}–{to}</>}
          </div>
          {items.slice(from, to).map((e) => <Item key={e.id} entry={e} onOpen={onOpen} />)}
        </div>
      );
      offset += items.length;
    }
  }
  return <div className="health-items">
    <Pages count={count} page={page} set={setPage} />
    {rows}
  </div>;
}

function Item({ entry, onOpen, note }: { entry: Entry; note?: string } & Open) {
  return (
    <button className="health-item" onClick={() => onOpen(entry)}>
      <EntryIcon title={entry.title} url={entry.url} icon={entry.icon} size={28} />
      <span className="entry-text">
        <span className="entry-title">{entry.title}</span>
        <span className="entry-sub">{note ?? entry.username}</span>
      </span>
    </button>
  );
}
