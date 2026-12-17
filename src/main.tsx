import { runtimeReady } from "./app/requirements";
import "./ui/styles.css";
import "./ui/editorial.css";

function stop(message: string) {
  const main = document.createElement("main");
  main.className = "auth";
  const card = document.createElement("div");
  card.className = "auth-card";
  card.setAttribute("role", "alert");
  const title = document.createElement("h1");
  title.textContent = "Pandora";
  const text = document.createElement("p");
  text.className = "auth-lead";
  text.textContent = message;
  card.append(title, text);
  main.append(card);
  document.getElementById("root")?.replaceChildren(main);
}

async function launch() {
  if (!await runtimeReady()) {
    stop("Защищённый запуск недоступен. Обновите приложение и системный WebView. Хранилище не открывалось.");
    return;
  }
  await import("./app/bootstrap");
}

void launch().catch(() => stop("Не удалось загрузить Pandora. Перезапустите приложение, не удаляя его данные."));
