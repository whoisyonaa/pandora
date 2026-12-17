import { NO_FOLDERS } from "../shared";
import { ChevronDown, ExternalLink, History, Pencil, Star } from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { copySecret, startEdit, useStore } from "../../app/store";
import { hostOf, openableUrl } from "../../core/icon";
import type { Entry } from "../../core/types";
import { folderCaption } from "../../core/folders";
import { platform } from "../../platform";
import { ago, plural } from "../hooks";
import { Button, CopyButton, EntryIcon, IconButton, PasswordText, StrengthMeter } from "../primitives";
import { CodeList } from "./BackupCodes";
import { entryActions, favorite } from "./actions";

function Row({ label, children, onCopy, copyLabel, trailing, tapToCopy }: { label: string; children: ReactNode; onCopy?: () => Promise<boolean>; copyLabel?: string; trailing?: ReactNode; tapToCopy?: boolean }) {
  const content = (
    <>
      <span className="row-label">{label}</span>
      <span className="row-value">{children}</span>
    </>
  );
  return (
    <div className="detail-row">
      {tapToCopy && onCopy ? (
        <button className="row-main is-tappable" onClick={onCopy}>
          {content}
        </button>
      ) : (
        <div className="row-main">{content}</div>
      )}
      <div className="row-actions">
        {trailing}
        {onCopy && <CopyButton label={copyLabel ?? "Скопировать"} onCopy={onCopy} />}
      </div>
    </div>
  );
}

type DetailProps = { entry: Entry; mobile?: boolean };
type Reveal = { kind: "password" } | { kind: "history"; index: number } | { kind: "code"; id: string };

export function EntryView(props: DetailProps) {
  const { id, deviceId, rev, updatedAt } = props.entry;
  // Remount before painting another version. A revealed credential must not
  // survive a remote update (even a timestamp/revision tie on two devices).
  return <EntryDetail key={JSON.stringify([id, deviceId, rev, updatedAt])} {...props} />;
}

function EntryDetail({ entry, mobile }: DetailProps) {
  const folders = useStore((s) => s.session?.doc.folders ?? NO_FOLDERS);
  const usage = useStore((s) => s.session?.doc.usage[entry.id]);
  // A restored or merged record can have equal version stamps but different fields.
  // Bind the user's reveal to this immutable instance, without retaining a secret in state.
  const version = useMemo(() => Symbol(), [entry]);
  const [opened, setOpened] = useState<{ version: symbol; value: Reveal } | null>(null);
  const reveal = opened?.version === version ? opened.value : null;
  const setReveal = (value: Reveal | null) => setOpened(value ? { version, value } : null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const revealed = reveal?.kind === "password";
  const historyIndex = reveal?.kind === "history" ? reveal.index : null;
  useEffect(() => {
    if (!reveal && !historyOpen) return;
    const hide = () => { setReveal(null); setHistoryOpen(false); };
    const timer = setTimeout(hide, reveal?.kind === "code" ? 20_000 : 25_000);
    document.addEventListener("visibilitychange", hide);
    window.addEventListener("blur", hide);
    return () => { clearTimeout(timer); document.removeEventListener("visibilitychange", hide); window.removeEventListener("blur", hide); };
  }, [reveal, historyOpen]);
  const url = openableUrl(entry.url);
  const host = hostOf(entry.url);
  const path = useMemo(() => folderCaption(folders, entry.folderId), [folders, entry.folderId]);
  const trashed = Boolean(entry.deletedAt);

  return (
    <article className={`detail${mobile ? " is-mobile" : ""}`} aria-label={entry.title}>
      <header className="detail-head">
        <EntryIcon title={entry.title} url={entry.url} icon={entry.icon} size={mobile ? 56 : 52} />
        <div className="detail-title">
          <h2>{entry.title}</h2>
          <p>
            {path || "Без папки"}
            {trashed && <span className="badge badge-danger">в корзине</span>}
          </p>
        </div>
        {!mobile && !trashed && (
          <div className="detail-tools">
            <IconButton label={entry.favorite ? "Убрать из избранного" : "В избранное"} active={entry.favorite} onClick={() => favorite(entry)}>
              <Star size={18} fill={entry.favorite ? "currentColor" : "none"} />
            </IconButton>
            <Button tone="secondary" icon={<Pencil size={15} />} onClick={() => startEdit(entry)}>
              Изменить
            </Button>
          </div>
        )}
      </header>

      {entry.type === "login" && (
        <section className="card">
          {entry.username && (
            <Row label="Логин" tapToCopy={mobile} onCopy={() => copySecret(entry, entry.username, "Логин")} copyLabel="Скопировать логин">
              {entry.username}
            </Row>
          )}
          {entry.password && (
            <Row
              label="Пароль"
              tapToCopy={mobile}
              onCopy={() => copySecret(entry, entry.password, "Пароль")}
              copyLabel="Скопировать пароль"
              trailing={
                <IconButton
                  label={revealed ? "Скрыть пароль" : "Показать пароль"}
                  onClick={(e) => {
                    e.stopPropagation();
                    setReveal(revealed ? null : { kind: "password" });
                  }}
                >
                  <span className="reveal-text">{revealed ? "Скрыть" : "Показать"}</span>
                </IconButton>
              }
            >
              {revealed ? <PasswordText value={entry.password} /> : <span className="masked">{"•".repeat(Math.min(16, Math.max(8, entry.password.length)))}</span>}
            </Row>
          )}
          {entry.password && (
            <div className="detail-strength">
              <StrengthMeter password={entry.password} />
            </div>
          )}
          {entry.url && (
            <Row
              label="Сайт"
              trailing={
                url && (
                  <IconButton label="Открыть сайт" onClick={() => platform().openExternal(url)}>
                    <ExternalLink size={17} />
                  </IconButton>
                )
              }
              onCopy={() => copySecret(entry, entry.url, "Адрес")}
              copyLabel="Скопировать адрес"
            >
              <span className="url-host">{host || entry.url}</span>
            </Row>
          )}
          {!entry.username && !entry.password && !entry.url && <p className="card-empty">Здесь пока пусто</p>}
        </section>
      )}

      <CodeList entry={entry} shown={reveal?.kind === "code" ? reveal.id : null}
        setShown={id => setReveal(id ? { kind: "code", id } : null)} />
      {entry.notes && (
        <section className="card">
          <div className="card-label">Заметка</div>
          <p className="notes">{entry.notes}</p>
        </section>
      )}

      {entry.tags.length > 0 && (
        <div className="tags">
          {entry.tags.map((t) => (
            <span key={t} className="tag">
              {t}
            </span>
          ))}
        </div>
      )}

      {entry.passwordHistory.length > 0 && (
        <section className="card">
          <button className="history-toggle" aria-expanded={historyOpen} onClick={() => { setHistoryOpen((v) => !v); setReveal(null); }}>
            <History size={16} />
            <span>Прежние пароли · {entry.passwordHistory.length}</span>
            <ChevronDown size={16} className={historyOpen ? "rot" : ""} />
          </button>
          {historyOpen &&
            entry.passwordHistory.map((h, i) => (
              <Row key={i} label={ago(h.changedAt)} onCopy={() => copySecret(entry, h.password, "Пароль")}
                copyLabel={"Скопировать прежний пароль " + (i + 1)}
                trailing={<IconButton label={(historyIndex === i ? "Скрыть" : "Показать") + " прежний пароль " + (i + 1)}
                  onClick={() => { setReveal(historyIndex === i ? null : { kind: "history", index: i }); }}>
                  <span className="reveal-text">{historyIndex === i ? "Скрыть" : "Показать"}</span>
                </IconButton>}>
                {historyIndex === i ? <PasswordText value={h.password} /> : <span className="masked">••••••••</span>}
              </Row>
            ))}
        </section>
      )}

      {mobile && (
        <section className="card action-list">
          {entryActions(entry)
            .filter((a) => !["copy-pw", "copy-user", "open"].includes(a.id))
            .map((a) => (
              <button key={a.id} className={`action-item${a.danger ? " is-danger" : ""}`} onClick={a.run}>
                {a.icon}
                <span>{a.label}</span>
              </button>
            ))}
        </section>
      )}

      <footer className="detail-meta">
        Изменено {ago(entry.updatedAt)} · создано {new Date(entry.createdAt).toLocaleDateString("ru")}
        {usage?.count ? ` · пароль скопирован ${usage.count} ${plural(usage.count, "раз", "раза", "раз")}` : ""}
      </footer>
    </article>
  );
}
