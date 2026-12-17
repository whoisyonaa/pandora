import { useEffect, useRef, useState, useSyncExternalStore } from "react";

export function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (cb) => {
      const m = window.matchMedia(query);
      m.addEventListener("change", cb);
      return () => m.removeEventListener("change", cb);
    },
    () => window.matchMedia(query).matches,
    () => false,
  );
}

/** Keep the Android touch tree mounted through rotations, tablets and split screen.
 * A width-only switch here remounted editors, CSV selections and the PIN keypad. */
export function useIsMobile() {
  const narrow = useMediaQuery("(max-width: 759px)");
  return narrow || document.documentElement.dataset.platform === "android";
}

export function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

// Expire on focus/visibility changes too: an app may resume before its
// suspended timer runs. Store only visibility or a local selection key.
function useTimedValue<T extends boolean | string | null>(empty: T, disabled: boolean) {
  const [visible, setVisible] = useState<T>(empty);
  useEffect(() => {
    if (disabled) { setVisible(empty); return; }
    if (visible === empty) return;
    const hide = () => setVisible(empty);
    const timer = setTimeout(hide, 20_000);
    document.addEventListener("visibilitychange", hide);
    window.addEventListener("blur", hide);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", hide);
      window.removeEventListener("blur", hide);
    };
  }, [visible, disabled, empty]);
  return [disabled ? empty : visible, setVisible] as const;
}

/** Reveal is an explicit, short-lived choice. Keep the draft, not its visibility. */
export function useTransientReveal(disabled = false) {
  return useTimedValue<boolean>(false, disabled);
}

export function useTransientSelection<T extends string>(disabled = false) {
  return useTimedValue<T | null>(null, disabled);
}

export function useHotkeys(map: Record<string, (e: KeyboardEvent) => void>, enabled = true) {
  const ref = useRef(map);
  ref.current = map;
  useEffect(() => {
    if (!enabled) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing) return;
      // Letters come from the physical key (e.code), so Ctrl+N works on the Russian layout too (e.key would be "т").
      const key = /^Key[A-Z]$/.test(e.code) ? e.code.slice(3).toLowerCase() : e.key.length === 1 ? e.key.toLowerCase() : e.key;
      const combo = [e.ctrlKey || e.metaKey ? "mod" : "", e.shiftKey ? "shift" : "", e.altKey ? "alt" : "", key].filter(Boolean).join("+");
      if (combo !== "mod+l" && document.querySelector(".sheet, .ctx-menu")) return;
      const fn = ref.current[combo];
      if (fn) fn(e);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [enabled]);
}

export function isTypingTarget(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null;
  return Boolean(el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable));
}

/** Relative time in Russian, short. */
export function ago(iso: string | null | undefined): string {
  if (!iso) return "никогда";
  const diff = Date.now() - Date.parse(iso);
  const m = Math.round(diff / 60_000);
  if (m < 1) return "только что";
  if (m < 60) return `${m} мин назад`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} ч назад`;
  const d = Math.round(h / 24);
  if (d < 30) return `${d} дн назад`;
  return new Date(iso).toLocaleDateString("ru", { day: "numeric", month: "long", year: "numeric" });
}

export function plural(n: number, one: string, few: string, many: string): string {
  const a = Math.abs(n) % 100;
  const b = a % 10;
  if (a > 10 && a < 20) return many;
  if (b > 1 && b < 5) return few;
  if (b === 1) return one;
  return many;
}
