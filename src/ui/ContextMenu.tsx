import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { create } from "zustand";
import type { Action } from "./vault/actions";

type Menu = { x: number; y: number; actions: Action[] };
const useMenu = create<{ menu: Menu | null }>(() => ({ menu: null }));

export const openMenu = (x: number, y: number, actions: Action[]) => useMenu.setState({ menu: { x, y, actions } });
export const closeMenu = () => useMenu.setState({ menu: null });

export function ContextMenuHost() {
  const menu = useMenu((s) => s.menu);
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: 0, top: 0 });

  useLayoutEffect(() => {
    if (!menu || !ref.current) return;
    const r = ref.current.getBoundingClientRect();
    setPos({ left: Math.min(menu.x, window.innerWidth - r.width - 8), top: Math.min(menu.y, window.innerHeight - r.height - 8) });
    ref.current.querySelector<HTMLButtonElement>("button")?.focus();
  }, [menu]);

  useEffect(() => {
    if (!menu) return;
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent) {
        if (e.key !== "Escape") return;
        e.preventDefault();
        e.stopPropagation();
      }
      if (e.type === "pointerdown" && ref.current?.contains(e.target as Node)) return;
      closeMenu();
    };
    window.addEventListener("pointerdown", close, true);
    window.addEventListener("keydown", close, true);
    window.addEventListener("blur", close);
    window.addEventListener("resize", close);
    return () => {
      window.removeEventListener("pointerdown", close, true);
      window.removeEventListener("keydown", close, true);
      window.removeEventListener("blur", close);
      window.removeEventListener("resize", close);
    };
  }, [menu]);

  if (!menu) return null;
  return createPortal(
    <div
      ref={ref}
      className="ctx-menu"
      role="menu"
      style={pos}
      onKeyDown={(e) => {
        const items = Array.from(ref.current?.querySelectorAll<HTMLButtonElement>("button") ?? []);
        const i = items.indexOf(document.activeElement as HTMLButtonElement);
        if (e.key === "ArrowDown") (items[(i + 1) % items.length] ?? items[0])?.focus();
        if (e.key === "ArrowUp") (items[(i - 1 + items.length) % items.length] ?? items[0])?.focus();
      }}
    >
      {menu.actions.map((a) => (
        <button
          key={a.id}
          role="menuitem"
          className={`ctx-item${a.danger ? " is-danger" : ""}`}
          onClick={() => {
            closeMenu();
            a.run();
          }}
        >
          {a.icon}
          <span>{a.label}</span>
          {a.hint && <span className="ctx-hint">{a.hint}</span>}
        </button>
      ))}
    </div>,
    document.body,
  );
}
