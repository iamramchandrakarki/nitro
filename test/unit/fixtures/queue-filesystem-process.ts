import { createStorageNodeTaskDriver } from "../../../src/runtime/internal/queue/_storage-node.ts";
import type { TaskQueueExecutionMetadata } from "../../../src/types/runtime/queue.ts";
import { readFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";

const [mode, base] = process.argv.slice(2) as [string, string];
const send = (message: unknown) =>
  new Promise<void>((resolve, reject) => {
    if (!process.send || !process.connected || process.exitCode !== undefined) {
      reject(new Error("The queue worker fixture requires a connected Node IPC channel."));
      return;
    }
    process.send(message, (error) => (error ? reject(error) : resolve()));
  });

try {
  const executions: TaskQueueExecutionMetadata[] = [];
  const driver = await createStorageNodeTaskDriver(
    {
      driver: "storage",
      storage: { driver: "fs", base },
      pollIntervalMs: 25,
      leaseDurationMs: 150,
      maxAttempts: 3,
      backoff: { strategy: "fixed", initialDelayMs: 0 },
    },
    async (_name, _payload, context) => {
      executions.push(context);
      await send({ event: "executing", pid: process.pid, context });
      if (mode === "first") {
        await new Promise(() => {});
      }
      return { ok: true };
    }
  );

  if (mode === "first") {
    await driver.enqueue({
      id: "restart-job",
      name: "reports:generate",
      payload: { day: 1 },
      options: {},
    });
    await send({ event: "enqueued", record: await driver.inspect("restart-job") });
  } else {
    await send({
      event: "beforeStart",
      record: await driver.inspect("restart-job"),
      owner: await readFile(`${base}/worker-owner.json`, "utf8"),
    });
  }

  const lifetime = setInterval(() => {}, 60_000);
  try {
    await driver.start?.();
    if (mode === "second") {
      while ((await driver.inspect("restart-job"))?.status !== "succeeded") {
        await sleep(10);
      }
      await send({
        event: "recovered",
        executions,
        record: await driver.inspect("restart-job"),
      });
    }
    await new Promise<void>((resolve) => {
      process.once("message", () => resolve());
    });
  } finally {
    await driver.stop?.();
    clearInterval(lifetime);
  }
} catch (error) {
  const ownerState = await readFile(`${base}/worker-owner.json`, "utf8").catch(() => "");
  await send({
    event: "error",
    owner: ownerState,
    error: error instanceof Error ? { message: error.message, stack: error.stack } : String(error),
  });
  process.exitCode = 1;
}
