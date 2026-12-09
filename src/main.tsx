import React from "react";
import ReactDOM from "react-dom/client";
import { boot, errorText } from "./app/store";
import { initPlatform } from "./platform";
import { App, Unsupported } from "./ui/App";
import { applyPrefs } from "./ui/prefs";
import "./ui/styles.css";

const root = ReactDOM.createRoot(document.getElementById("root")!);

async function start() {
  applyPrefs();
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

void start();
