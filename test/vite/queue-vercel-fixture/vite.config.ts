import { nitro } from "nitro/vite";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [
    nitro({
      preset: "vercel",
      serverDir: "./server",
      experimental: { tasks: true, taskQueue: true },
      queue: { driver: "vercel-queue" },
      vercel: {
        queues: { triggers: [{ topic: "orders", retryAfterSeconds: 60 }] },
      },
    }),
  ],
});
