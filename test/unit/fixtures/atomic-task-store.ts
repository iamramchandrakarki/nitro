import type { QueuedTask } from "../../../src/types/runtime/queue.ts";
import type { TaskQueueStateStore } from "../../../src/runtime/internal/queue/_driver.ts";

/** Deterministic test-only CAS fixture; not a durable backend. */
export function createAtomicTaskStore(initial: QueuedTask[] = []): TaskQueueStateStore {
  const entries = new Map(initial.map((task) => [task.id, structuredClone(task)]));
  return {
    async get(id) {
      return structuredClone(entries.get(id) || null);
    },
    async list() {
      return structuredClone([...entries.values()]);
    },
    async put(task) {
      await Promise.resolve();
      if (entries.has(task.id)) throw new Error("already exists");
      entries.set(task.id, structuredClone(task));
    },
    async compareAndSwap(current, next) {
      await Promise.resolve();
      if (JSON.stringify(entries.get(current.id)) !== JSON.stringify(current)) return false;
      entries.set(next.id, structuredClone(next));
      return true;
    },
  };
}
