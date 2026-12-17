import { Github } from "lucide-react";
import { useRef, useState } from "react";
import { checkForUpdate, PANDORA_GITHUB, type UpdateStatus } from "../app/updates";
import type { Platform } from "../platform/types";
import { Button } from "./primitives";

const strings = {
  ru: {
    label: "Обновления Pandora", check: "Проверить обновления", busy: "Проверяю…", repo: "Pandora на GitHub",
    release: "Открыть релиз", available: "Доступна версия", current: "Для этой платформы установлена актуальная версия.",
    limited: "GitHub ограничил запросы. Попробуйте позже.", retry: "Не раньше",
    missing: "В последнем релизе нет установщика для этой платформы.", network: "Нет связи с GitHub. Проверьте подключение.",
    timeout: "GitHub не ответил вовремя.", invalid: "Не удалось проверить сведения о релизе.",
    unsupported: "Проверка недоступна для этой сборки.",
  },
  en: {
    label: "Pandora updates", check: "Check for updates", busy: "Checking…", repo: "Pandora on GitHub",
    release: "Open release", available: "Update available:", current: "You’re up to date for this platform.",
    limited: "GitHub has limited requests. Try again later.", retry: "Try after",
    missing: "The latest release has no installer for this platform.", network: "Could not reach GitHub. Check your connection.",
    timeout: "GitHub did not respond in time.", invalid: "Could not verify the release information.",
    unsupported: "Update checks are unavailable for this build.",
  },
};

export function UpdateCheck({ platform, locale = "ru" }: {
  platform: Pick<Platform, "kind" | "version" | "http" | "openExternal">;
  locale?: "ru" | "en";
}) {
  const text = strings[locale];
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<UpdateStatus>();
  const pending = useRef(false);
  if (platform.kind === "web") return null;
  async function check() {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setResult(undefined);
    try { setResult(await checkForUpdate(platform)); }
    finally { pending.current = false; setBusy(false); }
  }
  const status = !result ? (busy ? text.busy : "")
    : result.kind === "available" ? text.available + " " + result.asset.version + " (" + result.asset.name + ")."
    : result.kind === "limited" && result.retryAt
      ? text.limited + " " + text.retry + " " + new Date(result.retryAt).toLocaleString(locale) + "."
      : text[result.kind];
  return <section aria-label={text.label}>
    <Button busy={busy} onClick={() => void check()}>{text.check}</Button>{" "}
    <Button tone="ghost" icon={<Github size={16} aria-hidden />} onClick={() => platform.openExternal(PANDORA_GITHUB)}>
      {text.repo}
    </Button>
    <p role="status" aria-live="polite" aria-atomic="true">{status}</p>
    {result?.kind === "available" && <Button onClick={() => platform.openExternal(result.release)}>{text.release}</Button>}
  </section>;
}
