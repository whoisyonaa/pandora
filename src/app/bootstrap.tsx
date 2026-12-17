import React from "react";
import ReactDOM from "react-dom/client";
import { boot, errorText } from "./store";
import { autofillLaunch } from "../platform/autofill";
import { AutofillAuth } from "../ui/Autofill";
import { initPlatform } from "../platform";
import { App, Unsupported } from "../ui/App";
import { applyPrefs } from "../ui/prefs";

const root = ReactDOM.createRoot(document.getElementById("root")!);

async function start() {
  applyPrefs();
  const auth = await autofillLaunch();
  if (auth) {
    document.documentElement.dataset.platform = "android";
    root.render(<AutofillAuth {...auth} />);
    return;
  }
  const platform = await initPlatform();
  if (!platform) {
    root.render(<Unsupported message="Pandora работает как приложение для Windows и Android. В обычном браузере хранилище не открывается." />);
    return;
  }
  root.render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  );
  try {
    await boot();
  } catch (error) {
    root.render(<Unsupported message={`Не удалось открыть хранилище: ${errorText(error)}. Файл не изменён.`} />);
  }
}

void start().catch(() => root.render(<Unsupported message="Не удалось открыть Pandora. Закройте этот экран и попробуйте снова." />));
