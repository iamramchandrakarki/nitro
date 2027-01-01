export { defineTask, runTask } from "./internal/task.ts";
import { queueConfig } from "#nitro/virtual/task-queue";
import type { TaskDeliveryMetadata, TaskRetryHandler } from "nitro/types";
import { getTaskQueueDriver } from "./internal/queue/_runtime.ts";
import { TaskQueueCapabilityError } from "./internal/queue/_errors.ts";
import { retryVercelTask } from "./internal/queue/_vercel.ts";

/** @internal Reserved Vercel topic delivery. */
export async function __handleVercelTaskQueueMessage(
  message: unknown,
  metadata: TaskDeliveryMetadata
): Promise<boolean> {
  if (!queueConfig || queueConfig.driver !== "vercel-queue") {
    if (typeof message === "object" && message !== null && "__nitro_task_queue" in message) {
      throw new TaskQueueCapabilityError(
        "A reserved Nitro task delivery requires queue.driver: 'vercel-queue'."
      );
    }
    return false;
  }
  const driver = await getTaskQueueDriver();
  if (!driver.handle) {
    throw new TaskQueueCapabilityError("The task queue driver does not support native delivery.");
  }
  return driver.handle(message, metadata);
}

/** @internal Vercel's retry callback only affects errors from reserved task deliveries. */
export const __retryVercelTaskQueueMessage: TaskRetryHandler = (error, metadata) =>
  retryVercelTask(error, metadata);

export {
  enqueueTask,
  inspectTask,
  listQueuedTasks,
  TaskQueueCapabilityError,
  TaskRetryError,
} from "./queue.ts";
export type {
  EnqueueTaskOptions,
  QueuedTaskReceipt,
  TaskQueueQuery,
  TaskQueueState,
} from "nitro/types";
