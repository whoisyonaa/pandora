import { NO_ENTRIES, NO_FOLDERS } from "./shared";
import { AlertTriangle, Clock, Copy as CopyIcon, Globe, ShieldCheck } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import { useStore } from "../app/store";
import { auditEntries } from "../core/audit";
import { estimateStrength } from "../core/strength";
import type { Entry } from "../core/types";
import { plural } from "./hooks";
import { EntryIcon, Empty } from "./primitives";

type Group = "weak" | "reused" | "old" | "insecure";

export function Health({ onOpen }: { onOpen: (e: Entry) => void }) {
  const entries = useStore((s) => s.session?.doc.entries ?? NO_ENTRIES);
  const report = useMemo(() => auditEntries(entries), [entries]);
  const [open, setOpen] = useState<Group | null>(null);
  const score = report.total ? Math.round(((report.total - report.issues) / report.total) * 100) : 100;

  const groups: { id: Group; title: string; icon: ReactNode; count: number; text: string; items: ReactNode }[] = [
    {
      id: "reused",
      title: "Повторяются",
      icon: <CopyIcon size={18} />,
      count: report.reused.reduce((n, g) => n + g.length, 0),
      text: "Один пароль на нескольких сайтах: утечка с одного открывает остальные",
      items: report.reused.map((g, i) => (
        <div key={i} className="health-cluster">
          <div className="health-cluster-head">
            Один пароль · {g.length} {plural(g.length, "сайт", "сайта", "сайтов")}
          </div>
          {g.map((e) => (
            <Item key={e.id} entry={e} onOpen={onOpen} />
          ))}
        </div>
      )),
    },
    {
      id: "weak",
      title: "Слабые",
      icon: <AlertTriangle size={18} />,
      count: report.weak.length,
      text: "Такие пароли подбираются за минуты",
      items: report.weak.map((e) => <Item key={e.id} entry={e} onOpen={onOpen} note={estimateStrength(e.password).hint ?? undefined} />),
    },
    {
      id: "old",
      title: "Давно не менялись",
      icon: <Clock size={18} />,
      count: report.old.length,
      text: "Старше года. Обновите самые важные: почту, банк, Госуслуги",
      items: report.old.map((e) => <Item key={e.id} entry={e} onOpen={onOpen} />),
    },
    {
      id: "insecure",
      title: "Без HTTPS",
      icon: <Globe size={18} />,
      count: report.insecure.length,
      text: "Адрес начинается с http://. Проверьте, есть ли у сайта защищённая версия",
      items: report.insecure.map((e) => <Item key={e.id} entry={e} onOpen={onOpen} />),
    },
  ];

  if (!report.total) {
    return (
      <div className="health">
        <Empty icon={<ShieldCheck size={28} />} title="Проверять пока нечего">
          Добавьте записи с паролями, и здесь появится их проверка.
        </Empty>
      </div>
    );
  }

  return (
    <div className="health">
      <section className="health-hero">
        <div className={`health-ring ${score >= 90 ? "good" : score >= 60 ? "mid" : "bad"}`} style={{ ["--p" as string]: score }}>
          <span>{score}</span>
        </div>
        <div>
          <h2>{report.issues ? `${report.issues} ${plural(report.issues, "запись требует", "записи требуют", "записей требуют")} внимания` : "Всё в порядке"}</h2>
          <p>
            Проверено {report.total} {plural(report.total, "пароль", "пароля", "паролей")}. Проверка идёт только на устройстве, пароли никуда не отправляются.
          </p>
        </div>
      </section>
      {groups.map((g) => (
        <section key={g.id} className={`health-group${g.count ? "" : " is-clear"}`}>
          <button className="health-group-head" aria-expanded={open === g.id} disabled={!g.count} onClick={() => setOpen(open === g.id ? null : g.id)}>
            <span className="health-icon">{g.icon}</span>
            <span className="health-text">
              <span className="health-title">{g.title}</span>
              <span className="health-desc">{g.count ? g.text : "Не найдено"}</span>
            </span>
            <span className="health-count">{g.count}</span>
          </button>
          {open === g.id && <div className="health-items">{g.items}</div>}
        </section>
      ))}
    </div>
  );
}

function Item({ entry, onOpen, note }: { entry: Entry; onOpen: (e: Entry) => void; note?: string }) {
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
