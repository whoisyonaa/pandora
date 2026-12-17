import type { CapacitorConfig } from "@capacitor/cli";

// appId и схема https://localhost обязаны совпадать с версией 0.x:
// иначе Android не обновит приложение поверх старого и WebView потеряет
// доступ к старому localStorage, где лежит хранилище 0.x.
const config: CapacitorConfig = {
  appId: "com.pandora.passwords",
  appName: "Pandora",
  webDir: "dist",
  loggingBehavior: "none",
  android: {
    backgroundColor: "#0b0b0c",
    allowMixedContent: false,
    captureInput: true,
    webContentsDebuggingEnabled: false,
    // The active bundle uses ES2022, native inert dialogs and WebAssembly.
    minWebViewVersion: 102,
  },
  server: {
    androidScheme: "https",
    hostname: "localhost",
    errorPath: "compatibility.html",
    cleartext: false,
  },
  plugins: {
    CapacitorHttp: { enabled: false },
  },
};

export default config;
