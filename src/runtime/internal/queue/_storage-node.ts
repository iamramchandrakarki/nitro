import { createStorage } from "unstorage";
import type { TaskQueueDriver, TaskQueueStateStore, ExecuteQueuedTask } from "./_driver.ts";
import type { QueuedTask, TaskQueueStorageConfig } from "../../../types/task-queue.ts";
import { acquireFileWorkerLock, type FileWorkerLock } from "./_file-lock.ts";
import { createUnstorageTaskStore } from "./_unstorage-store.ts";
import { createStorageTaskQueue } from "./storage.ts";

export async function createStorageNodeTaskDriver(
  config: TaskQueueStorageConfig,
  execute: ExecuteQueuedTask
): Promise<TaskQueueDriver> {
  const storage = config.storage as Required<NonNullable<TaskQueueStorageConfig["storage"]>>;
  if (!storage?.base) {
    throw new Error(
      "Task queue storage.base was not resolved. Load Nitro's configuration before starting the queue."
    );
  }
  const { default: filesystem } = await import(
    storage.driver === "fs" ? "unstorage/drivers/fs" : "unstorage/drivers/fs-lite"
  );
  const store = createUnstorageTaskStore(
    createStorage({ driver: filesystem({ base: storage.base, atomic: true }) })
  );
  return createLockedStorageDriver(store, execute, {
    base: storage.base,
    leaseDurationMs: config.leaseDurationMs ?? 30_000,
    pollIntervalMs: config.pollIntervalMs ?? 1000,
    retry: config,
  });
}

export function createLockedStorageDriver(
  store: TaskQueueStateStore,
  execute: ExecuteQueuedTask,
  options: {
    base: string;
    leaseDurationMs: number;
    pollIntervalMs: number;
    retry?: TaskQueueStorageConfig;
    now?: () => number;
  }
): TaskQueueDriver {
  let owner: FileWorkerLock | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let polling: Promise<void> | undefined;
  let started = false;
  let stopped = false;
  let notified = false;
  let stopWorker: Promise<void> | undefined;
  const queue = createStorageTaskQueue({
    store,
    execute,
    leaseDurationMs: options.leaseDurationMs,
    retry: options.retry,
    now: options.now,
    ownsWorker: () => started && !stopped && !!owner,
    notify: requestPoll,
  });

  function schedule(delay: number) {
    if (!started || stopped || timer) return;
    timer = setTimeout(
      () => {
        timer = undefined;
        notified = false;
        void tick();
      },
      Math.max(0, delay)
    );
    timer.unref?.();
  }

  async function tick() {
    if (!started || stopped || !owner || polling) return;
    polling = (async () => {
      try {
        await owner?.heartbeat();
        await queue.start?.();
        if (started && !stopped) await owner?.heartbeat();
      } catch (error) {
        stopped = true;
        console.error("[nitro] Task storage worker stopped after lock or poll failure:", error);
      } finally {
        polling = undefined;
        if (started && !stopped) schedule(options.pollIntervalMs);
      }
    })();
    await polling;
  }

  function requestPoll() {
    if (!started || stopped || notified) return;
    notified = true;
    if (polling) {
      void polling.finally(() => {
        if (started && !stopped) {
          notified = false;
          schedule(0);
        }
      });
    } else {
      if (timer) clearTimeout(timer);
      timer = undefined;
      notified = false;
      schedule(0);
    }
  }

  return {
    ...queue,
    async start() {
      if (started || stopped) return;
      owner = await acquireFileWorkerLock(options.base, {
        leaseDurationMs: options.leaseDurationMs,
        now: options.now,
      });
      started = true;
      await tick();
    },
    async stop() {
      if (stopWorker) return stopWorker;
      stopped = true;
      if (timer) clearTimeout(timer);
      timer = undefined;
      stopWorker = (async () => {
        await polling;
        await queue.stop?.();
        await owner?.release();
        owner = undefined;
        started = false;
      })();
      return stopWorker;
    },
  };
}
