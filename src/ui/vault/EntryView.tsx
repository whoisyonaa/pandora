import { NO_ENTRIES, NO_FOLDERS } from "../shared";
import { ChevronDown, ExternalLink, History, Pencil, Star } from "lucide-react";
import { useState, type ReactNode } from "react";
import { copySecret, mutate, startEdit, useStore } from "../../app/store";
import { hostOf, openableUrl } from "../../core/icon";
import type { Entry } from "../../core/types";
import { folderPath, toggleFavorite } from "../../core/vault";
import { deviceId, platform } from "../../platform";
import { ago, plural } from "../hooks";
import { Button, CopyButton, EntryIcon, IconButton, PasswordText, StrengthMeter } from "../primitives";
import { entryActions } from "./actions";

function Row({ label, children, onCopy, copyLabel, trailing, tapToCopy }: { label: string; children: ReactNode; onCopy?: () => void; copyLabel?: string; trailing?: ReactNode; tapToCopy?: boolean }) {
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

export function EntryView({ entry, mobile }: { entry: Entry; mobile?: boolean }) {
  const folders = useStore((s) => s.session?.doc.folders ?? NO_FOLDERS);
  const usage = useStore((s) => s.session?.doc.usage[entry.id]);
  const [revealed, setRevealed] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const url = openableUrl(entry.url);
  const host = hostOf(entry.url);
  const path = folderPath(folders, entry.folderId);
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
            <IconButton label={entry.favorite ? "Убрать из избранного" : "В избранное"} active={entry.favorite} onClick={() => mutate((d) => toggleFavorite(d, entry.id, deviceId()))}>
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
            <Row label="Логин" tapToCopy={mobile} onCopy={() => void copySecret(entry, entry.username, "Логин")} copyLabel="Скопировать логин">
              {entry.username}
            </Row>
          )}
          {entry.password && (
            <Row
              label="Пароль"
              tapToCopy={mobile}
              onCopy={() => void copySecret(entry, entry.password, "Пароль")}
              copyLabel="Скопировать пароль"
              trailing={
                <IconButton
                  label={revealed ? "Скрыть пароль" : "Показать пароль"}
                  onClick={(e) => {
                    e.stopPropagation();
                    setRevealed((v) => !v);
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
              onCopy={() => void copySecret(entry, entry.url, "Адрес")}
              copyLabel="Скопировать адрес"
            >
              <span className="url-host">{host || entry.url}</span>
            </Row>
          )}
          {!entry.username && !entry.password && !entry.url && <p className="card-empty">Здесь пока пусто</p>}
        </section>
      )}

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
          <button className="history-toggle" aria-expanded={historyOpen} onClick={() => setHistoryOpen((v) => !v)}>
            <History size={16} />
            <span>Прежние пароли · {entry.passwordHistory.length}</span>
            <ChevronDown size={16} className={historyOpen ? "rot" : ""} />
          </button>
          {historyOpen &&
            entry.passwordHistory.map((h, i) => (
              <Row key={i} label={ago(h.changedAt)} onCopy={() => void copySecret(entry, h.password, "Пароль")}>
                <PasswordText value={h.password} />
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
