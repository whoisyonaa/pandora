import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

export default defineConfig({
  base: "./",
  plugins: [react()],
  server: { host: "127.0.0.1", hmr: false },
  build: {
    target: ["es2022", "chrome102"],
    cssTarget: "chrome102",
    sourcemap: false,
    assetsInlineLimit: 0,
    chunkSizeWarningLimit: 900,
  },
  test: {
    globals: true,
    // Node 25+ exposes a process-wide Web Storage getter. Only jsdom should
    // supply per-test local/session storage; never share a host storage file.
    pool: "forks",
    poolOptions: { forks: { execArgv: ["--no-experimental-webstorage"] } },
    minWorkers: 1,
    maxWorkers: 2,
    environment: "jsdom",
    setupFiles: ["./src/test/setup.ts"],
    testTimeout: 30000,
    include: ["src/{app,core,platform,ui,test}/**/*.{test,spec}.{ts,tsx}"],
  },
});
