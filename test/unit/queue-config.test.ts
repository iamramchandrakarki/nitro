import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "pathe";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadOptions } from "../../src/config/loader.ts";
import { createNitro } from "../../src/nitro.ts";
import { ensureDep } from "../../src/utils/dep.ts";

vi.mock(import("../../src/utils/dep.ts"), async (importOriginal) => ({
  ...(await importOriginal()),
  ensureDep: vi.fn(),
}));
const tempDirs: string[] = [];

afterEach(async () => {
  vi.clearAllMocks();
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

describe("persistent task queue config", () => {
  it("is disabled unless both the queue and experimental flag are opted in", async () => {
    const rootDir = await fixture();
    expect((await loadOptions({ rootDir })).queue).toBe(false);
    expect(
      (
        await loadOptions({
          rootDir,
          experimental: { taskQueue: true } as any,
        })
      ).queue
    ).toBe(false);
    expect((await loadOptions({ rootDir, queue: { driver: "storage" } as any })).queue).toBe(false);
  });

  it("resolves persistent fs-lite defaults from the project directory", async () => {
    const rootDir = await fixture();
    const options = await loadOptions({
      rootDir,
      experimental: { taskQueue: true } as any,
      queue: { driver: "storage" },
    });
    expect(options.queue).toEqual({
      driver: "storage",
      storage: { driver: "fs-lite", base: join(rootDir, ".data/nitro/queue") },
      pollIntervalMs: 1000,
      leaseDurationMs: 30_000,
    });
  });

  it("preserves supported filesystem settings", async () => {
    const rootDir = await fixture();
    const options = await loadOptions({
      rootDir,
      experimental: { taskQueue: true } as any,
      queue: {
        driver: "storage",
        storage: { driver: "fs", base: "./queue-records" },
        pollIntervalMs: 25,
        leaseDurationMs: 200,
        maxAttempts: 2,
        retry: "never",
        logAfterFailures: 1,
        backoff: { strategy: "fixed", initialDelayMs: 5, factor: 1, maxDelayMs: 5 },
      },
    });
    expect(options.queue).toEqual({
      driver: "storage",
      storage: { driver: "fs", base: join(rootDir, "queue-records") },
      pollIntervalMs: 25,
      leaseDurationMs: 200,
      maxAttempts: 2,
      retry: "never",
      logAfterFailures: 1,
      backoff: { strategy: "fixed", initialDelayMs: 5, factor: 1, maxDelayMs: 5 },
    });
  });

  it.each([
    { error: "Unsupported task queue driver", queue: { driver: "cloudflare" } },
    {
      error: "pollIntervalMs must be a positive integer",
      queue: { driver: "storage", pollIntervalMs: 0 },
    },
    {
      error: "leaseDurationMs must be a positive integer",
      queue: { driver: "storage", leaseDurationMs: -1 },
    },
  ])("rejects invalid options: $error", async ({ error, queue }) => {
    const rootDir = await fixture();
    await expect(
      loadOptions({ rootDir, experimental: { taskQueue: true } as any, queue } as any)
    ).rejects.toThrow(error);
  });

  it("rejects Vercel delivery outside its preset", async () => {
    const rootDir = await fixture();
    await expect(
      loadOptions({
        rootDir,
        experimental: { taskQueue: true } as any,
        queue: { driver: "vercel-queue" },
        preset: "node-server",
      })
    ).rejects.toThrow("requires the Vercel preset");
  });

  it("resolves the SDK only when building a Vercel queue", async () => {
    vi.mocked(ensureDep).mockResolvedValue("/project/node_modules/@vercel/queue/index.mjs");
    const nitro = await createNitro({
      rootDir: await fixture(),
      experimental: { taskQueue: true },
      queue: { driver: "vercel-queue" },
      preset: "vercel",
    });
    try {
      expect(nitro.options.vercel?.queues).toEqual({
        triggers: [{ topic: "__nitro_task_queue" }],
      });
      expect(ensureDep).not.toHaveBeenCalled();

      await nitro.hooks.callHook("build:before", nitro);
      expect(ensureDep).toHaveBeenCalledOnce();
      expect(ensureDep).toHaveBeenCalledWith({
        id: "@vercel/queue",
        dir: nitro.options.rootDir,
        deps: nitro.options.deps,
        projectOnly: true,
      });
      expect(nitro.options.alias["@vercel/queue"]).toBe(
        "/project/node_modules/@vercel/queue/index.mjs"
      );
    } finally {
      await nitro.close();
    }
  });
});

async function fixture() {
  const rootDir = await mkdtemp(join(tmpdir(), "nitro-queue-config-"));
  tempDirs.push(rootDir);
  return rootDir;
}
