import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "pathe";
import { afterEach, describe, expect, it } from "vitest";
import { createStorage } from "unstorage";
import type { QueuedTask } from "../../src/types/runtime/queue.ts";
import { createUnstorageTaskStore } from "../../src/runtime/internal/queue/_unstorage-store.ts";

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((path) => rm(path, { recursive: true, force: true }))
  );
});

describe.each(["fs", "fs-lite"] as const)("unstorage %s task records", (driverName) => {
  it("persists writes, filters lists, and rejects stale replacement", async () => {
    const base = await mkdtemp(join(tmpdir(), `nitro-queue-${driverName}-`));
    directories.push(base);
    const { default: driver } = await import(
      driverName === "fs" ? "unstorage/drivers/fs" : "unstorage/drivers/fs-lite"
    );
    const store = createUnstorageTaskStore(createStorage({ driver: driver({ base }) }));
    const older = task("older", "2026-01-01T00:00:00.000Z");
    const newer = task("newer", "2026-01-02T00:00:00.000Z", "other:task", "failed");
    await store.put(newer);
    await store.put(older);

    expect((await store.list()).map(({ id }) => id)).toEqual(["older", "newer"]);
    expect((await store.list({ name: "reports:generate" })).map(({ id }) => id)).toEqual(["older"]);
    expect((await store.list({ status: "failed" })).map(({ id }) => id)).toEqual(["newer"]);
    expect((await store.list({ limit: 1 })).map(({ id }) => id)).toEqual(["older"]);

    const current = (await store.get("older"))!;
    const updated = { ...structuredClone(current), status: "succeeded" as const };
    expect(await store.compareAndSwap(current, updated)).toBe(true);
    expect(await store.compareAndSwap(current, { ...updated, status: "failed" })).toBe(false);
    expect((await store.get("older"))?.status).toBe("succeeded");
    await expect(store.put(older)).rejects.toThrow("already exists");

    const clone = await store.get("older");
    clone!.name = "mutated";
    expect((await store.get("older"))?.name).toBe("reports:generate");

    const reopened = createUnstorageTaskStore(createStorage({ driver: driver({ base }) }));
    expect((await reopened.get("older"))?.status).toBe("succeeded");
  });
});

function task(
  id: string,
  date: string,
  name = "reports:generate",
  status: QueuedTask["status"] = "pending"
): QueuedTask {
  return {
    id,
    name,
    payload: {},
    status,
    options: {
      maxAttempts: 3,
      retry: "always",
      logAfterFailures: 1,
      delayMs: 0,
      backoff: { strategy: "exponential", initialDelayMs: 1000, factor: 2, maxDelayMs: 30_000 },
    },
    createdAt: date,
    updatedAt: date,
    availableAt: date,
    attempts: [],
  };
}
