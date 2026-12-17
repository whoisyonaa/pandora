import { defineConfig } from "vitest/config";
export default defineConfig({
  test: {
    environment: "node", include: ["scripts/e2e/*.live.ts"], testTimeout: 90_000, hookTimeout: 30_000,
    pool: "forks", poolOptions: { forks: { execArgv: ["--no-experimental-webstorage"] } },
    minWorkers: 1, maxWorkers: 1,
  },
});
