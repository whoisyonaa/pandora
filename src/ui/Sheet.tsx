import { X } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useIsMobile } from "./hooks";
import { IconButton } from "./primitives";

type Props = {
  open: boolean;
  onClose: () => void;
  title?: string;
  children: ReactNode;
  size?: "small" | "medium" | "large";
  footer?: ReactNode;
};

/**
 * Bottom sheet on phones (drag the grabber or the header down to dismiss, velocity-aware),
 * centred dialog on desktop. Focus is trapped and restored; Esc closes.
 */
export function Sheet({ open, onClose, title, children, size = "medium", footer }: Props) {
  const mobile = useIsMobile();
  const panel = useRef<HTMLDivElement>(null);
  const [closing, setClosing] = useState(false);
  const drag = useRef<{ y: number; t: number; dy: number; v: number } | null>(null);

  useEffect(() => {
    if (!open) return;
    setClosing(false);
    const prev = document.activeElement as HTMLElement | null;
    const node = panel.current;
    const first = node?.querySelector<HTMLElement>("[autofocus], input, textarea, button:not(.sheet-close)");
    (first ?? node)?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      const sheets = document.querySelectorAll(".sheet");
      if (sheets[sheets.length - 1] !== node) return; // only the top-most sheet reacts
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
      if (e.key === "Tab" && node) {
        const items = Array.from(node.querySelectorAll<HTMLElement>("button, input, textarea, select, a[href], [tabindex]:not([tabindex='-1'])")).filter((el) => !el.hasAttribute("disabled"));
        if (!items.length) return;
        const firstEl = items[0]!;
        const lastEl = items[items.length - 1]!;
        if (e.shiftKey && document.activeElement === firstEl) {
          e.preventDefault();
          lastEl.focus();
        } else if (!e.shiftKey && document.activeElement === lastEl) {
          e.preventDefault();
          firstEl.focus();
        }
      }
    };
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      prev?.focus?.({ preventScroll: true });
    };
  }, [open, onClose]);

  if (!open) return null;

  const onPointerDown = (e: React.PointerEvent) => {
    if (!mobile) return;
    drag.current = { y: e.clientY, t: performance.now(), dy: 0, v: 0 };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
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
  const onPointerUp = () => {
    const d = drag.current;
    drag.current = null;
    const node = panel.current;
    if (!d || !node) return;
    node.style.removeProperty("transition");
    const height = node.getBoundingClientRect().height;
    if (d.dy > height * 0.3 || d.v > 0.6) {
      setClosing(true);
      node.style.transform = `translateY(100%)`;
      setTimeout(onClose, 220);
    } else node.style.transform = "";
  };

  return createPortal(
    <div className={`sheet-root ${mobile ? "is-mobile" : "is-desktop"}${closing ? " is-closing" : ""}`}>
      <div className="sheet-scrim" onClick={onClose} aria-hidden />
      <div ref={panel} className={`sheet sheet-${size}`} role="dialog" aria-modal="true" aria-label={title} tabIndex={-1}>
        {mobile && (
          <div className="sheet-grab" onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}>
            <span />
          </div>
        )}
        {title && (
          <header className="sheet-head" onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}>
            <h2>{title}</h2>
            {!mobile && (
              <IconButton label="Закрыть" className="sheet-close" onClick={onClose}>
                <X size={18} />
              </IconButton>
            )}
          </header>
        )}
        <div className="sheet-body">{children}</div>
        {footer && <footer className="sheet-foot">{footer}</footer>}
      </div>
    </div>,
    document.body,
  );
}
