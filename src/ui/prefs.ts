import { create } from "zustand";

export type ThemePref = "system" | "dark" | "light";
export type Accent = "graphite" | "mint" | "sky" | "amber" | "rose";
export type Prefs = { theme: ThemePref; accent: Accent; compact: boolean };

const KEY = "pandora.prefs.v2";
const DEFAULTS: Prefs = { theme: "dark", accent: "graphite", compact: false };

function load(): Prefs {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<Prefs> | null;
    // 0.x kept the theme separately; map its dark/light choice once.
    const legacyTheme = localStorage.getItem("pandora.theme.v1");
    const theme = raw?.theme && ["system", "dark", "light"].includes(raw.theme)
      ? raw.theme : legacyTheme === "light" ? "light" : DEFAULTS.theme;
    const accent = raw?.accent && ["graphite", "mint", "sky", "amber", "rose"].includes(raw.accent)
      ? raw.accent : DEFAULTS.accent;
    return { theme, accent, compact: raw?.compact === true };
  } catch {
    return DEFAULTS;
  }
}

export const usePrefs = create<Prefs>(load);

export function setPrefs(patch: Partial<Prefs>) {
  usePrefs.setState(patch);
  try { localStorage.setItem(KEY, JSON.stringify(usePrefs.getState())); }
  catch { /* Appearance still applies to this session when preferences are read-only. */ }
  applyPrefs();
}

const media = typeof window !== "undefined" ? window.matchMedia("(prefers-color-scheme: light)") : null;

export function resolvedTheme(): "dark" | "light" {
  const { theme } = usePrefs.getState();
  return theme === "system" ? (media?.matches ? "light" : "dark") : theme;
}

export function applyPrefs() {
  const p = usePrefs.getState();
  const root = document.documentElement;
  const theme = resolvedTheme();
  root.dataset.theme = theme;
  root.dataset.accent = p.accent;
  root.dataset.density = p.compact ? "compact" : "comfortable";
  root.style.colorScheme = theme;
  window.pandora?.setTitleBarTheme?.(theme);
}

media?.addEventListener("change", () => usePrefs.getState().theme === "system" && applyPrefs());
