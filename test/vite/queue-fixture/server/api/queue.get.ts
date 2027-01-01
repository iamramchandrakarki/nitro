import { defineHandler } from "nitro/h3";
import { enqueueTask, inspectTask, listQueuedTasks } from "nitro/queue";

export default defineHandler(async () => {
  const { id } = await enqueueTask("retry", { value: "persisted" }, { maxAttempts: 2 });
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const task = await inspectTask(id);
    if (task?.status === "succeeded" || task?.status === "failed") {
      return { id, task, listed: await listQueuedTasks({ name: "retry" }) };
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("Queued task did not reach a terminal state.");
});
