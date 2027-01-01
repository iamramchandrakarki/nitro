import { useNitroHooks } from "../app.ts";
import { queueConfig } from "#nitro/virtual/task-queue";
import { loadTaskQueueDriver } from "./_runtime.ts";

export default async function taskQueuePlugin(): Promise<void> {
  if (!queueConfig) return;
  const driver = await loadTaskQueueDriver();
  if (driver.start) {
    useNitroHooks().hook("close", () => driver.stop?.());
    await driver.start();
  }
}
