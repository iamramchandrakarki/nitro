import type { TaskQueueConfig } from "nitro/types";
import type { ExecuteQueuedTask, TaskQueueDriver } from "../internal/queue/_driver.ts";

export const queueConfig: TaskQueueConfig | false = false;

export async function createTaskQueueDriver(_execute: ExecuteQueuedTask): Promise<TaskQueueDriver> {
  throw new Error("Task queue is disabled. Configure queue.driver before using enqueueTask.");
}
