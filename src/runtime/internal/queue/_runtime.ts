import { createTaskQueueDriver } from "#nitro/virtual/task-queue";
import type { TaskQueueDriver } from "./_driver.ts";
import type { TaskQueueExecutionMetadata } from "nitro/types";
import { runTask } from "../task.ts";
import { useNitroApp } from "../app.ts";
import { afterNitroReady } from "../async-plugins.ts";

let pending: Promise<TaskQueueDriver> | undefined;

/** Used by startup; waiting for app.ready here would deadlock its own plugin initialization. */
export function loadTaskQueueDriver(): Promise<TaskQueueDriver> {
  pending ??= Promise.resolve()
    .then(() =>
      createTaskQueueDriver(async (name, payload, taskQueue: TaskQueueExecutionMetadata) => {
        const { result } = await runTask(name, { payload, context: { taskQueue } });
        return result;
      })
    )
    .catch((error) => {
      pending = undefined;
      throw error;
    });
  return pending;
}

export async function getTaskQueueDriver(): Promise<TaskQueueDriver> {
  const app = useNitroApp();
  return afterNitroReady(app, loadTaskQueueDriver);
}
