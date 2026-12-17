import { X } from "lucide-react";
import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useIsMobile } from "./hooks";
import { IconButton } from "./primitives";

type Props = {
  open: boolean;
  busy?: boolean;
  onClose: () => void;
  title?: string;
  children: ReactNode;
  size?: "small" | "medium" | "large";
  footer?: ReactNode;
};

// Sheets are portals. Mark both the vault and underlying dialogs as inert,
// without taking ownership of an inert attribute set by another component.
const layers = new Set<HTMLElement>();
const muted = new Set<HTMLElement>();
let front: HTMLElement | undefined;

function updateLayers() {
  const ordered = Array.from(document.querySelectorAll<HTMLElement>("body > .sheet-root")).filter(el => layers.has(el));
  front = ordered.pop();
  const app = document.getElementById("root");
  if (front && app) ordered.push(app);
  for (const item of muted) {
    if (!ordered.includes(item)) {
      item.removeAttribute("inert");
      muted.delete(item);
    }
  }
  for (const item of ordered) {
    if (!item.hasAttribute("inert")) {
      item.setAttribute("inert", "");
      muted.add(item);
    }
  }
}

function tabStops(node: HTMLElement) {
  const all = node.querySelectorAll<HTMLElement>("button, input, textarea, select, a[href], [tabindex]");
  return Array.from(all).filter(el => {
    if (el.tabIndex < 0 || el.matches(":disabled, input[type=hidden]") || el.closest("[hidden], [inert]")) return false;
    const style = getComputedStyle(el);
    return style.visibility !== "hidden" && style.display !== "none" &&
      (typeof el.checkVisibility !== "function" || el.checkVisibility());
  });
}

/**
 * Bottom sheet on phones (drag the grabber or the header down to dismiss, velocity-aware),
 * centred dialog on desktop. Focus is trapped and restored; Esc closes.
 */
export function Sheet({ open, busy = false, onClose, title, children, size = "medium", footer }: Props) {
  const mobile = useIsMobile();
  const close = useRef(onClose);
  close.current = busy ? () => {} : onClose;
  const panel = useRef<HTMLDivElement>(null);
  const [closing, setClosing] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const drag = useRef<{ y: number; t: number; dy: number; v: number } | null>(null);

  // Capture the opener before React applies autoFocus to any portal children.
  const opener = useMemo(() => open && document.activeElement instanceof HTMLElement ? document.activeElement : null, [open]);
  useLayoutEffect(() => {
    const node = panel.current, layer = node?.parentElement;
    if (!open || !node || !layer) return;
    setClosing(false);
    layers.add(layer);
    updateLayers();
    if (front === layer && !node.contains(document.activeElement)) {
      const items = tabStops(node);
      const first = items.find(el => el.hasAttribute("autofocus")) ?? items.find(el => !el.classList.contains("sheet-close"));
      (first ?? items[0] ?? node).focus({ preventScroll: true });
    }
    const onKey = (e: KeyboardEvent) => {
      if (front !== layer || e.isComposing) return;
      if (e.key === "Escape") {
        e.stopPropagation();
        e.preventDefault();
        if (!e.repeat) close.current();
      }
      if (e.key === "Tab") {
        const items = tabStops(node);
        const at = items.findIndex(el => el === document.activeElement);
        if (at < 0 || (e.shiftKey ? at === 0 : at === items.length - 1)) {
          e.preventDefault();
          ((e.shiftKey ? items.at(-1) : items[0]) ?? node).focus();
        }
      }
    };
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      if (timer.current) clearTimeout(timer.current);
      drag.current = null;
      const wasFront = front === layer;
      layers.delete(layer);
      updateLayers();
      if (wasFront && opener?.isConnected && !opener.closest("[inert], [hidden]"))
        opener.focus({ preventScroll: true });
    };
  }, [open, opener]);

  // A pending save is not dismissible; do not animate the panel away either.
  useLayoutEffect(() => {
    const node = panel.current;
    if (!busy || !node || (!drag.current && !timer.current)) return;
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    drag.current = null;
    node.style.removeProperty("transition");
    node.style.removeProperty("transform");
    setClosing(false);
  }, [busy]);
  if (!open) return null;

  const onPointerDown = (e: React.PointerEvent) => {
    if (busy || !mobile || (e.target as HTMLElement).closest("button")) return;
    drag.current = { y: e.clientY, t: performance.now(), dy: 0, v: 0 };
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    panel.current?.style.setProperty("transition", "none");
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d || !panel.current) return;
    const dy = e.clientY - d.y;
    const now = performance.now();
    d.v = (dy - d.dy) / Math.max(1, now - d.t);
    d.t = now;
    d.dy = dy;
    // Rubber-band upward drags instead of letting the sheet detach from the bottom edge.
    const offset = dy < 0 ? -Math.sqrt(-dy) * 2 : dy;
    panel.current.style.transform = `translateY(${offset}px)`;
  };
  const release = (cancelled: boolean) => {
    const d = drag.current;
    drag.current = null;
    const node = panel.current;
    if (!d || !node) return;
    node.style.removeProperty("transition");
    const height = node.getBoundingClientRect().height;
    if (!cancelled && (d.dy > (height || window.innerHeight) * 0.3 || (d.dy > 30 && d.v > 0.6 && performance.now() - d.t < 100))) {
      setClosing(true);
      node.style.transform = `translateY(100%)`;
      timer.current = setTimeout(() => { setClosing(false); node.style.transform = ""; close.current(); }, window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 220);
    } else node.style.transform = "";
  };

  return createPortal(
    <div className={`sheet-root ${mobile ? "is-mobile" : "is-desktop"}${closing ? " is-closing" : ""}`}>
      <div className="sheet-scrim" onClick={busy ? undefined : onClose} aria-hidden />
      <div ref={panel} className={`sheet sheet-${size}`} role="dialog" aria-busy={busy || undefined} aria-modal="true" aria-label={title} tabIndex={-1}>
        {mobile && (
          <div className="sheet-grab" onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={() => release(false)} onPointerCancel={() => release(true)}>
            <span />
          </div>
        )}
        {title && (
          <header className="sheet-head" onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={() => release(false)} onPointerCancel={() => release(true)}>
            <h2>{title}</h2>
            <IconButton label="Закрыть" className="sheet-close" disabled={busy} onClick={onClose}>
              <X size={18} />
            </IconButton>

          </header>
        )}
        <div className="sheet-body">{children}</div>
        {footer && <footer className="sheet-foot">{footer}</footer>}
      </div>
    </div>,
    document.body,
  );
}
