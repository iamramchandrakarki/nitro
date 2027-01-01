import { afterEach, describe, expect, it, vi } from "vitest";
import { createStorageTaskQueue } from "../../src/runtime/internal/queue/storage.ts";
import type { QueuedTask } from "../../src/types/runtime/queue.ts";
import { TaskRetryError } from "../../src/runtime/internal/queue/_errors.ts";
import { createAtomicTaskStore } from "./fixtures/atomic-task-store.ts";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const stop of cleanups) stop();
  cleanups.length = 0;
});

function setup(options: {
  execute: (name: string, payload: any) => Promise<unknown>;
  now?: () => number;
  store?: ReturnType<typeof createAtomicTaskStore>;
  workerId?: string;
  leaseDurationMs?: number;
  retry?: { maxAttempts?: number; backoff?: { initialDelayMs?: number } };
}) {
  const queue = createStorageTaskQueue({
    ...options,
    store: options.store || createAtomicTaskStore(),
    retry: { backoff: { initialDelayMs: 0 }, ...options.retry },
  });
  cleanups.push(() => queue.stop());
  return queue;
}

function enqueue(queue: ReturnType<typeof setup>, id = "run-1", options = {}) {
  return queue.enqueue({ id, name: "reports:generate", payload: { day: 1 }, options });
}

async function expectStatus(queue: ReturnType<typeof setup>, id: string, status: string) {
  await vi.waitFor(async () => {
    expect((await queue.inspect(id))?.status).toBe(status);
  });
}

describe("durable task queue state transitions", () => {
  it("executes a named task payload", async () => {
    const execute = vi.fn().mockResolvedValue({ ok: true });
    const queue = setup({ execute });
    await enqueue(queue);
    await queue.start();
    await expectStatus(queue, "run-1", "succeeded");
    expect(execute).toHaveBeenCalledWith(
      "reports:generate",
      { day: 1 },
      {
        id: "run-1",
        attempt: 1,
        maxAttempts: 3,
      }
    );
    expect(await queue.inspect("run-1")).toMatchObject({
      status: "succeeded",
      result: { ok: true },
      attempts: [{ number: 1, status: "succeeded" }],
    });
  });

  it("persists pending state and holds delayed retries until their due time", async () => {
    let now = 0;
    const execute = vi
      .fn()
      .mockRejectedValueOnce(new Error("temporary"))
      .mockResolvedValueOnce("done");
    const queue = setup({
      execute,
      now: () => now,
      retry: { maxAttempts: 2, backoff: { initialDelayMs: 1000 } },
    });
    await queue.enqueue({
      id: "delayed",
      name: "reports:generate",
      payload: {},
      options: { delayMs: 500 },
    });
    await queue.start();
    now = 499;
    expect(await queue.inspect("delayed")).toMatchObject({ status: "pending", attempts: [] });
    now = 500;
    await queue.start();
    await expectStatus(queue, "delayed", "retrying");
    const retry = await inspect(queue);
    expect(retry.attempts[0]).toMatchObject({ number: 1, status: "failed" });
    expect(Date.parse(retry.availableAt) - now).toBe(1000);
    expect(execute).toHaveBeenCalledTimes(1);
    now = 1500;
    await queue.start();
    await expectStatus(queue, "delayed", "succeeded");
    expect(execute).toHaveBeenCalledTimes(2);
  });

  it("stops after the chosen attempts and logs only at its failure threshold", async () => {
    let now = 0;
    const logger = { error: vi.fn() };
    const execute = vi.fn().mockRejectedValue(new Error("still broken"));
    const queue = createStorageTaskQueue({
      store: createAtomicTaskStore(),
      execute,
      now: () => now,
      logger,
      retry: { maxAttempts: 3, logAfterFailures: 2, backoff: { initialDelayMs: 10 } },
    });
    cleanups.push(() => queue.stop());
    await enqueue(queue, "exhausted");
    await queue.start();
    await expectStatus(queue, "exhausted", "retrying");
    expect(logger.error).not.toHaveBeenCalled();
    now = 10;
    await queue.start();
    await expectFailureCount(queue, "exhausted", 2);
    expect(logger.error).toHaveBeenCalledOnce();
    now = 30;
    await queue.start();
    await vi.waitFor(() => expect(execute).toHaveBeenCalledTimes(3));
    await expectStatus(queue, "exhausted", "failed");
    expect(logger.error).toHaveBeenCalledTimes(2);
    expect((await queue.inspect("exhausted"))!.attempts).toHaveLength(3);
  });

  it.each([
    { options: { retry: "never" as const }, name: "option", error: new Error("invalid") },
    { options: {}, name: "fatal error", error: new TaskRetryError("fatal") },
  ])("does not retry a fatal $name", async ({ options, error }) => {
    const execute = vi.fn().mockRejectedValue(error);
    const queue = setup({ execute });
    await queue.enqueue({
      id: "fatal",
      name: "reports:generate",
      payload: {},
      options: { maxAttempts: 10, ...options },
    });
    await queue.start();
    await expectStatus(queue, "fatal", "failed");
    expect(execute).toHaveBeenCalledOnce();
    expect((await queue.inspect("fatal"))!.attempts).toHaveLength(1);
  });

  it("allows one simultaneous claimant with an atomic store", async () => {
    const gate = deferred<void>();
    const execute = vi.fn().mockImplementation(() => gate.promise);
    const store = createAtomicTaskStore();
    const first = setup({ store, execute, workerId: "one", leaseDurationMs: 10_000 });
    const second = setup({ store, execute, workerId: "two", leaseDurationMs: 10_000 });
    await first.enqueue({
      id: "shared",
      name: "reports:generate",
      payload: {},
      options: {},
    });
    await Promise.all([first.start(), second.start()]);
    await vi.waitFor(() => expect(execute).toHaveBeenCalledOnce());
    expect((await first.inspect("shared"))!.attempts).toHaveLength(1);
    gate.resolve();
    cleanups.pop();
    await expectStatus(first, "shared", "succeeded");
    expect(execute).toHaveBeenCalledOnce();
    expect((await first.inspect("shared"))!.attempts).toHaveLength(1);
  });

  it("recovers a durable expired lease as a new attempt", async () => {
    let now = 0;
    const attemptTwo = deferred<void>();
    const firstStore = createAtomicTaskStore();
    const first = setup({
      execute: vi.fn().mockImplementation(() => new Promise(() => {})),
      now: () => now,
      leaseDurationMs: 100,
      store: firstStore,
    });
    cleanups.pop();
    await enqueue(first, "restart");
    await first.start();
    await vi.waitFor(async () => {
      expect((await first.inspect("restart"))?.status).toBe("executing");
    });
    const executing = (await first.inspect("restart"))!;
    const store = createAtomicTaskStore([executing]);

    now = 101;
    const restartedExecute = vi.fn().mockImplementation(() => attemptTwo.promise);
    const restarted = setup({
      store,
      execute: restartedExecute,
      now: () => now,
    });
    await restarted.start();
    await vi.waitFor(() => expect(restartedExecute).toHaveBeenCalledOnce());
    await expectStatus(restarted, "restart", "executing");
    expect(
      (await restarted.inspect("restart"))!.attempts.map(({ number, status }) => ({
        number,
        status,
      }))
    ).toEqual([
      { number: 1, status: "failed" },
      { number: 2, status: "executing" },
    ]);
  });

  it("does not overwrite a completed run when a duplicate handler returns", async () => {
    const gate = deferred<void>();
    const store = createAtomicTaskStore();
    const queue = setup({ store, execute: () => gate.promise, leaseDurationMs: 10_000 });
    await enqueue(queue, "late");
    await queue.start();
    await vi.waitFor(async () => {
      expect((await queue.inspect("late"))?.status).toBe("executing");
    });
    const claimed = (await store.get("late"))!;
    const completed: QueuedTask = structuredClone(claimed);
    completed.status = "succeeded";
    completed.updatedAt = new Date(2).toISOString();
    completed.result = "other consumer";
    completed.attempts[0]!.status = "succeeded";
    completed.attempts[0]!.finishedAt = completed.updatedAt;
    completed.lease = undefined;
    expect(await store.compareAndSwap(claimed, completed)).toBe(true);
    gate.resolve();
    await expectStatus(queue, "late", "succeeded");
    expect(await store.get("late")).toEqual(completed);
  });
});

async function expectFailureCount(queue: ReturnType<typeof setup>, id: string, count: number) {
  await vi.waitFor(async () => {
    expect(
      (await queue.inspect(id))?.attempts.filter((attempt) => attempt.status === "failed")
    ).toHaveLength(count);
  });
}

async function inspect(queue: ReturnType<typeof setup>): Promise<QueuedTask> {
  return (await queue.inspect("delayed"))!;
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((_resolve) => {
    resolve = _resolve;
  });
  return { promise, resolve };
}
