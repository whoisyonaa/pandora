import { createRoot } from "react-dom/client";
import { blankEntry, createFolder, emptyDoc, saveEntry } from "../../src/core/vault";
import { boot, commitDoc, createVault, openEntryMobile, useStore } from "../../src/app/store";
import { setPlatform } from "../../src/platform";
import { memoryPlatform } from "../../src/test/memoryPlatform";
import { App } from "../../src/ui/App";
import { setPrefs } from "../../src/ui/prefs";
import "../../src/ui/styles.css";
import "../../src/ui/editorial.css";

if (!import.meta.env.DEV) throw new Error("Synthetic UI fixture is for the local Vite development server only.");
const params = new URLSearchParams(location.search);
const { p } = memoryPlatform();
p.kind = params.get("mode") === "android" ? "android" : "electron";
p.version = "1.1.3";
p.http = async () => ({ status:503, headers:{}, body:"" });
p.openExternal = () => undefined;
document.documentElement.dataset.platform = p.kind;
setPlatform(p);
setPrefs({ accent:"graphite", theme:params.get("theme") === "light" ? "light" : "dark" });
await boot();
await createVault("Only synthetic browser fixture · 5406");
if (params.has("demo")) {
  let doc = emptyDoc();
  const folders = ["Личное", "Работа", "Путешествия"].map(name => {
    const next = createFolder(doc, name, null, "demo");
    doc = next.doc;
    return next.folder.id;
  });
  const rows = ["Почта", "Облако", "Календарь", "Студия", "Библиотека", "Музыка", "Заметки", "Авиабилеты", "Кино"];
  for (const [i, title] of rows.entries()) {
    const name = ["mail","drive","calendar","studio","books","music","notes","flights","cinema"][i];
    doc = saveEntry(doc, { ...blankEntry("demo", folders[i === 7 ? 2 : i % 3 === 0 ? 1 : 0]), title,
      username:i % 3 === 0 ? "anna@example.com" : "anna.work", url:"https://" + name + ".example.com",
      password:crypto.randomUUID(), favorite:i < 2, tags:i === 0 ? ["почта","работа"] : [],
      notes:i === 0 ? "Основной адрес для переписки с командой." : "" }, "demo");
  }
  await commitDoc(() => doc);
  const id = doc.entries.find(e => e.title === rows[0])!.id;
  useStore.setState({ tab:"vault", selectedId:id, offerQuickUnlock:false, sort:"title" });
  if (params.get("demo") === "detail") openEntryMobile(id);
} else useStore.setState({ tab:"settings", offerQuickUnlock:false });
createRoot(document.getElementById("root")!).render(<App />);
