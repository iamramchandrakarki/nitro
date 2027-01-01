import type { Driver, Storage } from "unstorage";
import type { QueuedTask } from "../../../types/task-queue.ts";
import type { TaskQueueStateStore } from "./_driver.ts";

/** Process-local serialization is safe only while the filesystem worker lock is held. */
export function createUnstorageTaskStore(storage: Storage): TaskQueueStateStore {
  const key = (id: string) => `runs:${id}`;
  const updates = new Map<string, Promise<unknown>>();

  async function update(id: string, operation: () => Promise<boolean>): Promise<boolean> {
    const pending = (updates.get(id) || Promise.resolve()).then(operation);
    updates.set(id, pending);
    try {
      return await pending;
    } finally {
      if (updates.get(id) === pending) updates.delete(id);
    }
  }

  return {
    get: async (id) => structuredClone(await storage.getItem<QueuedTask>(key(id))),
    list: async (query = {}) => {
      const keys = await storage.getKeys("runs");
      const records = await Promise.all(keys.map((id) => storage.getItem<QueuedTask>(id)));
      return records
        .filter(
          (record): record is QueuedTask =>
            record !== null &&
            (!query.name || record.name === query.name) &&
            (!query.status || record.status === query.status)
        )
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
        .slice(0, query.limit)
        .map((record) => structuredClone(record));
    },
    put: (task) =>
      update(task.id, async () => {
        if (await storage.hasItem(key(task.id))) {
          throw new Error(`Queued task ${task.id} already exists. Choose a different id.`);
        }
        await storage.setItem(key(task.id), structuredClone(task));
        return true;
      }).then(() => undefined),
    compareAndSwap: (current, next) =>
      update(current.id, async () => {
        const latest = await storage.getItem<QueuedTask>(key(current.id));
        if (JSON.stringify(latest) !== JSON.stringify(current)) return false;
        await storage.setItem(key(current.id), structuredClone(next));
        return true;
      }),
  };
}

export type { Driver };
