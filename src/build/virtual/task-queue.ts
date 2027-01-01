import type { Nitro } from "nitro/types";

export default function taskQueue(nitro: Nitro) {
  return {
    id: "#nitro/virtual/task-queue",
    template: () => {
      const queue = nitro.options.queue;
      if (!queue) {
        return /* js */ `
export const queueConfig = false;
export async function createTaskQueueDriver() {
  throw new Error("Task queue is disabled. Configure experimental.taskQueue and queue.driver before using enqueueTask.");
}`;
      }
      const driver =
        queue.driver === "storage"
          ? `import("#nitro/runtime/queue/_storage-node").then(r => r.createStorageNodeTaskDriver(queueConfig, execute))`
          : `import("#nitro/runtime/queue/_vercel").then(r => r.createVercelTaskDriver(queueConfig, execute))`;
      return /* js */ `
export const queueConfig = ${JSON.stringify(queue)};
export async function createTaskQueueDriver(execute) {
  return ${driver};
}`;
    },
  };
}
