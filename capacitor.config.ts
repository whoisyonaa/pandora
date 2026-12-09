import type { CapacitorConfig } from "@capacitor/cli";

// appId и схема https://localhost обязаны совпадать с версией 0.x:
// иначе Android не обновит приложение поверх старого и WebView потеряет
// доступ к старому localStorage, где лежит хранилище 0.x.
const config: CapacitorConfig = {
  appId: "com.pandora.passwords",
  appName: "Pandora",
  webDir: "dist",
  android: {
    backgroundColor: "#0b0b0c",
    allowMixedContent: false,
    captureInput: true,
    webContentsDebuggingEnabled: false,
  },
  server: {
    androidScheme: "https",
    hostname: "localhost",
    cleartext: false,
  },
  plugins: {
    CapacitorHttp: { enabled: false },
  },
};

export default config;
