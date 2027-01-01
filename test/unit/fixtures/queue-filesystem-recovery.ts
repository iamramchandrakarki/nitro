import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "pathe";
import type { QueuedTask } from "../../../src/types/runtime/queue.ts";

const fixture = new URL("./queue-filesystem-process.ts", import.meta.url);
const workers = new Set<ChildProcess>();
const base = await mkdtemp(join(tmpdir(), "nitro-queue-restart-"));

function cleanWorkers() {
  for (const worker of workers) worker.kill("SIGKILL");
}

process.once("exit", cleanWorkers);

try {
  const first = startWorker("first");
  const enqueued = await nextEvent(first, "enqueued");
  assert.equal(enqueued.record.status, "pending");
  assert.deepEqual(enqueued.record.attempts, []);

  const execution = await nextEvent(first, "executing");
  assert.equal(execution.context.id, "restart-job");
  assert.equal(execution.context.attempt, 1);
  assert.notEqual(execution.pid, process.pid);
  await stopWorker(first, "SIGKILL");

  const second = startWorker("second");
  const executingAgain = nextEvent(second, "executing").catch((error) => {
    second.child.kill("SIGKILL");
    throw error;
  });
  const beforeStart = await nextEvent(second, "beforeStart");
  assert.equal(beforeStart.record.status, "executing");
  assert.equal(beforeStart.record.attempts[0].number, 1);
  assert.equal(JSON.parse(beforeStart.owner).pid, execution.pid);

  const nextExecution = await executingAgain;
  assert.deepEqual(nextExecution.context, {
    id: "restart-job",
    attempt: 2,
    maxAttempts: 3,
  });
  const result = (await nextEvent(second, "recovered")) as {
    executions: { id: string; attempt: number; maxAttempts: number }[];
    record: QueuedTask;
  };
  assert.deepEqual(result.executions, [{ id: "restart-job", attempt: 2, maxAttempts: 3 }]);
  assert.equal(result.record.id, "restart-job");
  assert.equal(result.record.status, "succeeded");
  assert.deepEqual(result.record.result, { ok: true });
  assert.equal(result.record.attempts.length, 2);
  assert.equal(result.record.attempts[0].status, "failed");
  assert.match(result.record.attempts[0].error?.message || "", /lease expired/);
  assert.equal(result.record.attempts[1].status, "succeeded");
  assert.equal(result.record.lease, undefined);
  assert.deepEqual(
    result.executions.map(({ attempt }) => attempt),
    [2]
  );
  assert.equal(new Set(result.executions.map(({ id }) => id)).size, result.executions.length);

  await stopWorker(second);
  console.log(JSON.stringify({ ok: true, events: result }));
} catch (error) {
  cleanWorkers();
  console.error(JSON.stringify({ ok: false, error: String(error), stack: (error as Error).stack }));
  process.exitCode = 1;
} finally {
  await rm(base, { recursive: true, force: true });
}

function startWorker(mode: string) {
  const child = spawn(
    process.execPath,
    [
      "--experimental-strip-types",
      "--no-warnings=ExperimentalWarning",
      fixture.pathname,
      mode,
      base,
    ],
    { stdio: ["ignore", "ignore", "pipe", "ipc"] }
  );
  workers.add(child);
  const events = new Map<string, any>();
  const waiters = new Set<{
    event: string;
    resolve: (message: any) => void;
    reject: (error: Error) => void;
  }>();
  const stderr: string[] = [];
  child.stderr?.on("data", (chunk) => stderr.push(String(chunk)));
  child.on("message", (message: { event?: string; error?: { message?: string } }) => {
    if (message.event) events.set(message.event, message);
    const failure =
      message.event === "error"
        ? new Error(`${message.error?.message}\n${stderr.join("")}`)
        : undefined;
    for (const waiter of [...waiters]) {
      if (failure || waiter.event === message.event) {
        waiters.delete(waiter);
        if (failure) waiter.reject(failure);
        else waiter.resolve(message);
      }
    }
  });
  child.on("error", (error) => {
    for (const waiter of waiters) waiter.reject(error);
    waiters.clear();
  });
  child.once("exit", (code, signal) => {
    workers.delete(child);
    for (const waiter of waiters) {
      waiter.reject(new Error(`Worker exited (${code ?? signal}): ${stderr.join("")}`));
    }
    waiters.clear();
  });

  return {
    child,
    async next(event: string) {
      const cached = events.get(event);
      if (cached) return cached;
      return new Promise<any>((resolve, reject) => {
        const waiter = { event, resolve, reject };
        waiters.add(waiter);
        const timeout = setTimeout(() => {
          if (waiters.delete(waiter)) {
            reject(new Error(`Timed out waiting for ${event}: ${stderr.join("")}`));
          }
        }, 10_000);
        timeout.unref();
      });
    },
  };
}

async function nextEvent(worker: ReturnType<typeof startWorker>, event: string) {
  return worker.next(event);
}

async function stopWorker(worker: ReturnType<typeof startWorker>, signal?: NodeJS.Signals) {
  const exit = new Promise<void>((resolve) => {
    if (worker.child.exitCode !== null || worker.child.signalCode !== null) resolve();
    else worker.child.once("exit", () => resolve());
  });
  if (worker.child.exitCode === null && worker.child.signalCode === null) {
    if (signal) {
      worker.child.kill(signal);
    } else if (worker.child.connected) {
      try {
        await new Promise<void>((resolve, reject) => {
          worker.child.send({ event: "stop" }, (error) => (error ? reject(error) : resolve()));
        });
      } catch (error) {
        if (
          worker.child.connected &&
          worker.child.exitCode === null &&
          worker.child.signalCode === null
        ) {
          throw error;
        }
      }
    }
    await exit;
  }
  if (signal) assert.notEqual(worker.child.signalCode, null);
  else assert.equal(worker.child.exitCode, 0);
}
