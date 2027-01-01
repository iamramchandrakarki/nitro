import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { join } from "pathe";
import { describe, expect, test } from "vitest";
import type { Nitro } from "nitro/types";
import { resolveDep } from "../../src/utils/dep.ts";

const { createBuilder } = (await import(
  process.env.NITRO_VITE_PKG || "vite"
)) as typeof import("vite");
const rootDir = fileURLToPath(new URL("./queue-vercel-fixture", import.meta.url));

describe("persistent Vercel task queue", { concurrent: false }, () => {
  test("builds the real SDK client and preserves legacy queue triggers", async () => {
    const tmpDir = await mkdtemp(join(tmpdir(), "nitro-queue-vercel-"));
    const originalCwd = process.cwd();
    let nitro: Nitro | undefined;
    try {
      process.chdir(rootDir);
      const builder = await createBuilder({
        root: rootDir,
        logLevel: "warn",
        nitro: { output: { dir: join(tmpDir, "output") } },
        plugins: [
          {
            name: "capture-nitro",
            nitro: {
              setup(instance) {
                nitro = instance;
              },
            },
          },
        ],
      });
      await builder.buildApp();

      expect(nitro).toBeDefined();
      const projectSdk = resolveDep("@vercel/queue", {
        dir: rootDir,
        projectOnly: true,
        deps: nitro!.options.deps,
      });
      expect(projectSdk).toBeTypeOf("string");
      expect(nitro!.options.alias["@vercel/queue"]).toBe(projectSdk);
      expect(nitro!.options.handlers).toContainEqual(
        expect.objectContaining({ route: "/_vercel/queues/consumer" })
      );

      const functionDir = join(tmpDir, "output/functions/_vercel/queues/consumer.func");
      const config = JSON.parse(await readFile(join(functionDir, ".vc-config.json"), "utf8"));
      expect(config.experimentalTriggers).toEqual([
        {
          type: "queue/v2beta",
          topic: "orders",
          retryAfterSeconds: 60,
          consumer: "__vercel_Squeues_Sconsumer",
        },
        {
          type: "queue/v2beta",
          topic: "__nitro_task_queue",
          consumer: "__vercel_Squeues_Sconsumer",
        },
      ]);

      const [entry, consumer, driver] = await Promise.all([
        readFile(join(functionDir, "index.mjs"), "utf8"),
        readFile(join(functionDir, "_chunks/queue-handler.mjs"), "utf8"),
        readFile(join(functionDir, "_vercel.mjs"), "utf8"),
      ]);
      const sdkImport = consumer.match(/from "([^"]*@vercel\/queue[^"]*)"/)?.[1];
      expect(sdkImport).toBeDefined();
      const sdk = await readFile(join(functionDir, "_chunks", sdkImport!), "utf8");
      expect(entry).toContain('"driver": "vercel-queue"');
      expect(sdk).toContain("com.vercel.queue.v2beta");
      expect(consumer).toContain("vercel:queue");
      expect(driver).toContain("__nitro_task_queue");
    } finally {
      process.chdir(originalCwd);
      await rm(tmpDir, { recursive: true, force: true });
      await rm(join(rootDir, "node_modules/.nitro"), { recursive: true, force: true });
    }
  }, 60_000);
});
