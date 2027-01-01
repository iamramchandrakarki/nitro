import type {
  QueuedTask,
  QueuedTaskAttempt,
  QueuedTaskError,
  TaskQueueDefaults,
  TaskQueueInput,
} from "nitro/types";
import type { ExecuteQueuedTask, StorageTaskQueueDriver, TaskQueueStateStore } from "./_driver.ts";
import {
  isRetryNever,
  resolveTaskQueueRetryOptions,
  taskError,
  taskRetryDelay,
  validateEnqueueTaskOptions,
} from "./_retry.ts";

interface StorageTaskQueueOptions {
  store: TaskQueueStateStore;
  execute: ExecuteQueuedTask;
  retry?: TaskQueueDefaults;
  workerId?: string;
  leaseDurationMs?: number;
  now?: () => number;
  ownsWorker?: () => boolean;
  logger?: Pick<Console, "error">;
  notify?: () => void;
}

interface ActiveAttempt {
  promise: Promise<void>;
  renewal?: ReturnType<typeof setInterval>;
  renewalPending?: Promise<void>;
  renewalFailed?: boolean;
}

export function createStorageTaskQueue(options: StorageTaskQueueOptions): StorageTaskQueueDriver {
  const { store } = options;
  const now = options.now || Date.now;
  const retry = resolveTaskQueueRetryOptions(options.retry);
  const workerId = options.workerId || crypto.randomUUID();
  const leaseDurationMs = options.leaseDurationMs ?? 30_000;
  const logger = options.logger || console;
  const active = new Map<string, ActiveAttempt>();
  const claiming = new Set<string>();
  let stopped = false;

  async function enqueue(input: TaskQueueInput) {
    const provided = input.options || {};
    validateEnqueueTaskOptions({ id: input.id, ...provided });
    const resolved = resolveTaskQueueRetryOptions(retry, provided);
    const timestamp = new Date(now()).toISOString();
    const job: QueuedTask = {
      id: input.id,
      name: input.name,
      payload: structuredClone(input.payload),
      status: "pending",
      options: { ...resolved, delayMs: provided.delayMs ?? 0 },
      createdAt: timestamp,
      updatedAt: timestamp,
      availableAt: new Date(now() + (provided.delayMs ?? 0)).toISOString(),
      attempts: [],
    };
    await store.put(job);
    options.notify?.();
    return { id: job.id, name: job.name, status: job.status };
  }

  async function poll() {
    if (!canPoll()) return;
    const jobs = await store.list();
    for (const job of jobs) {
      if (!canPoll()) return;
      if (active.has(job.id) || claiming.has(job.id) || isTerminal(job)) continue;
      if (
        ((job.status === "pending" || job.status === "retrying") && isDue(job)) ||
        hasExpiredLease(job)
      ) {
        await claim(job);
      }
    }
  }

  async function claim(record: QueuedTask): Promise<void> {
    if (!canPoll() || active.has(record.id) || claiming.has(record.id)) return;
    claiming.add(record.id);
    try {
      let current: QueuedTask | undefined = record;
      while (current && canPoll()) {
        const recovered = recoverExpiredLease(current);
        if (recovered) {
          if (!(await store.compareAndSwap(current, recovered))) return;
          logAttemptFailure(recovered, recovered.attempts.at(-1)!);
          if (!canPoll() || !isDue(recovered) || recovered.status !== "retrying") {
            options.notify?.();
            return;
          }
          current = recovered;
        }
        const next = prepareClaim(current);
        if (!next || !(await store.compareAndSwap(current, next))) return;
        if (canPoll()) startExecution(next);
        return;
      }
    } finally {
      claiming.delete(record.id);
    }
  }

  function recoverExpiredLease(record: QueuedTask): QueuedTask | undefined {
    if (!hasExpiredLease(record)) return;
    const next = structuredClone(record);
    const crashed = next.attempts.at(-1)!;
    const timestamp = new Date(now()).toISOString();
    const exhausted =
      crashed.number >= record.options.maxAttempts || record.options.retry === "never";
    crashed.status = "failed";
    crashed.finishedAt = timestamp;
    crashed.error = taskError(
      new Error("Task lease expired before completion; the attempt may have run."),
      exhausted
    );
    next.updatedAt = timestamp;
    next.lease = undefined;
    next.error = crashed.error;
    if (exhausted) {
      next.status = "failed";
      next.availableAt = timestamp;
      return next;
    }
    next.status = "retrying";
    next.availableAt = new Date(
      now() + taskRetryDelay(record.options, crashed.number)
    ).toISOString();
    return next;
  }

  function prepareClaim(record: QueuedTask): QueuedTask | undefined {
    if ((record.status !== "pending" && record.status !== "retrying") || !isDue(record)) {
      return;
    }
    const next = structuredClone(record);
    const timestamp = new Date(now()).toISOString();
    next.status = "executing";
    next.updatedAt = timestamp;
    next.availableAt = timestamp;
    next.error = undefined;
    next.lease = {
      workerId,
      token: crypto.randomUUID(),
      expiresAt: now() + leaseDurationMs,
    };
    next.attempts.push({
      number: next.attempts.length + 1,
      status: "executing",
      startedAt: timestamp,
    });
    return next;
  }

  function startExecution(claimed: QueuedTask) {
    const token = claimed.lease!.token;
    const attempt: ActiveAttempt = { promise: Promise.resolve() };
    active.set(claimed.id, attempt);
    attempt.renewal = setInterval(
      () => {
        if (attempt.renewalPending || attempt.renewalFailed) return;
        attempt.renewalPending = renew(claimed.id, token)
          .then((valid) => {
            attempt.renewalFailed = !valid;
          })
          .catch((error) => {
            attempt.renewalFailed = true;
            try {
              logger.error(`[nitro] Could not renew queued task ${claimed.id}'s lease:`, error);
            } catch {}
          })
          .finally(() => {
            attempt.renewalPending = undefined;
          });
      },
      Math.max(1, Math.floor(leaseDurationMs / 3))
    );
    attempt.renewal.unref?.();
    attempt.promise = run(claimed, attempt)
      .catch((error) => {
        try {
          logger.error(`[nitro] Could not persist queued task ${claimed.id}'s outcome:`, error);
        } catch {}
      })
      .finally(() => {
        if (attempt.renewal) clearInterval(attempt.renewal);
        if (active.get(claimed.id) === attempt) active.delete(claimed.id);
        options.notify?.();
      });
  }

  async function renew(id: string, token: string): Promise<boolean> {
    const current = await store.get(id);
    if (!ownsAttempt(current, token)) return false;
    const next = structuredClone(current);
    next.lease!.expiresAt = now() + leaseDurationMs;
    return store.compareAndSwap(current, next);
  }

  async function run(claimed: QueuedTask, activeAttempt: ActiveAttempt): Promise<void> {
    const token = claimed.lease!.token;
    const attempt = claimed.attempts.at(-1)!;
    try {
      const result = await options.execute(claimed.name, claimed.payload, {
        id: claimed.id,
        attempt: attempt.number,
        maxAttempts: claimed.options.maxAttempts,
      });
      await activeAttempt.renewalPending;
      if (activeAttempt.renewalFailed) return;
      if (!(await settle(claimed, token, "succeeded", undefined, result))) options.notify?.();
    } catch (error) {
      await activeAttempt.renewalPending;
      if (activeAttempt.renewalFailed) return;
      const fatal = claimed.options.retry === "never" || isRetryNever(error);
      const serialized = taskError(error, fatal);
      const status = fatal || attempt.number >= claimed.options.maxAttempts ? "failed" : "retrying";
      const settled = await settle(claimed, token, status, serialized);
      if (settled) logAttemptFailure(claimed, { ...attempt, error: serialized });
      options.notify?.();
    }
  }

  async function settle(
    claimed: QueuedTask,
    token: string,
    status: "succeeded" | "failed" | "retrying",
    error?: QueuedTaskError,
    result?: unknown
  ): Promise<boolean> {
    const current = await store.get(claimed.id);
    if (!ownsAttempt(current, token)) return false;
    const next = structuredClone(current);
    const attempt = next.attempts.at(-1);
    if (!attempt || attempt.status !== "executing") return false;
    const timestamp = new Date(now()).toISOString();
    next.status = status;
    next.updatedAt = timestamp;
    next.availableAt = timestamp;
    next.lease = undefined;
    attempt.status = status === "retrying" ? "failed" : status;
    attempt.finishedAt = timestamp;
    attempt.error = error;
    next.error = status === "succeeded" ? undefined : error;
    next.result = status === "succeeded" ? result : next.result;
    if (status === "retrying") {
      next.availableAt = new Date(
        now() + taskRetryDelay(next.options, attempt.number)
      ).toISOString();
    }
    return store.compareAndSwap(current, next);
  }

  function logAttemptFailure(record: QueuedTask, attempt: QueuedTaskAttempt) {
    if (attempt.error && attempt.number >= record.options.logAfterFailures) {
      try {
        logger.error(
          `[nitro] Queued task ${record.id} failed attempt ${attempt.number}/${record.options.maxAttempts}.`,
          attempt.error
        );
      } catch {
        // Failure logging must not change an already persisted task outcome.
      }
    }
  }

  async function stop() {
    if (stopped) return;
    stopped = true;
    await Promise.allSettled([...active.values()].map(({ promise }) => promise));
  }

  return {
    enqueue,
    inspect: (id) => store.get(id),
    list: (query) => store.list(query),
    start: poll,
    stop,
  };

  function canPoll() {
    return !stopped && (!options.ownsWorker || options.ownsWorker());
  }

  function isDue(record: QueuedTask) {
    return (
      Number.isFinite(Date.parse(record.availableAt)) && Date.parse(record.availableAt) <= now()
    );
  }

  function hasExpiredLease(record: QueuedTask) {
    return Boolean(
      record.status === "executing" &&
      record.attempts.at(-1)?.status === "executing" &&
      record.lease &&
      record.lease.expiresAt <= now()
    );
  }

  function ownsAttempt(record: QueuedTask | null, token: string): record is QueuedTask {
    return Boolean(
      record &&
      record.status === "executing" &&
      record.attempts.at(-1)?.status === "executing" &&
      record.lease?.workerId === workerId &&
      record.lease.token === token
    );
  }
}

function isTerminal(record: QueuedTask) {
  return record.status === "succeeded" || record.status === "failed";
}
