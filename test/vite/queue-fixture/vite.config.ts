import { nitro } from "nitro/vite";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [
    nitro({
      serverDir: "./server",
      experimental: { tasks: true, taskQueue: true },
      queue: {
        driver: "storage",
        storage: { driver: "fs", base: ".data/queue" },
        pollIntervalMs: 10,
        leaseDurationMs: 1000,
        maxAttempts: 2,
        backoff: { strategy: "fixed", initialDelayMs: 5 },
      },
    }),
  ],
});
