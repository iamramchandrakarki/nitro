import type {
  EnqueueTaskOptions,
  QueuedTask,
  QueuedTaskError,
  TaskQueueDefaults,
  TaskQueueInput,
  TaskQueueRetryOptions,
  TaskQueueState,
} from "nitro/types";
import { TaskRetryError } from "./_errors.ts";

export function resolveTaskQueueRetryOptions(
  defaults: TaskQueueDefaults & { delayMs?: number } = {},
  options: TaskQueueInput["options"] = {}
): TaskQueueRetryOptions {
  const retry = options.retry ?? defaults.retry ?? "always";
  const maxAttempts = options.maxAttempts ?? defaults.maxAttempts ?? 3;
  const resolved: TaskQueueRetryOptions = {
    maxAttempts,
    retry,
    logAfterFailures: options.logAfterFailures ?? defaults.logAfterFailures ?? 1,
    backoff: {
      strategy: options.backoff?.strategy ?? defaults.backoff?.strategy ?? "exponential",
      initialDelayMs: options.backoff?.initialDelayMs ?? defaults.backoff?.initialDelayMs ?? 1000,
      factor: options.backoff?.factor ?? defaults.backoff?.factor ?? 2,
      maxDelayMs: options.backoff?.maxDelayMs ?? defaults.backoff?.maxDelayMs ?? 30_000,
    },
  };
  validateRetryOptions(resolved);
  return resolved;
}

export function validateEnqueueTaskOptions(options: EnqueueTaskOptions): void {
  if (options.id !== undefined && !/^[\w.-]{1,200}$/.test(options.id)) {
    throw new TypeError("Task id must be 1–200 letters, numbers, '.', '_' or '-'.");
  }
  if (options.delayMs !== undefined) {
    validateInteger("delayMs", options.delayMs, 0, 604_800_000);
  }
  if (options.retry !== undefined && options.retry !== "always" && options.retry !== "never") {
    throw new TypeError('Task retry must be "always" or "never".');
  }
  if (options.maxAttempts !== undefined) {
    validateInteger("maxAttempts", options.maxAttempts, 1, 1000);
  }
}

export function validateRetryOptions(options: TaskQueueRetryOptions): void {
  validateInteger("maxAttempts", options.maxAttempts, 1, 1000);
  if (options.retry !== "always" && options.retry !== "never") {
    throw new TypeError('Task retry must be "always" or "never".');
  }
  if (!["fixed", "exponential", "jitter"].includes(options.backoff.strategy)) {
    throw new TypeError('Task retry backoff.strategy must be "fixed", "exponential" or "jitter".');
  }
  validateInteger("logAfterFailures", options.logAfterFailures, 1, 1000);
  validateInteger("backoff.initialDelayMs", options.backoff.initialDelayMs, 0, 604_800_000);
  validateInteger("backoff.maxDelayMs", options.backoff.maxDelayMs, 0, 604_800_000);
  if (
    !Number.isFinite(options.backoff.factor) ||
    options.backoff.factor < 1 ||
    options.backoff.factor > 10
  ) {
    throw new TypeError("Task retry backoff.factor must be a number between 1 and 10.");
  }
}

export function isRetryNever(error: unknown): boolean {
  return (
    (error instanceof TaskRetryError && error.retry === false) ||
    (typeof error === "object" && error !== null && "retry" in error && error.retry === false)
  );
}

export function taskError(error: unknown, fatal = false): QueuedTaskError {
  const serialized =
    error instanceof Error
      ? { name: error.name, message: error.message, stack: error.stack }
      : { name: "TaskError", message: String(error) };
  return { ...serialized, fatal };
}

export function taskRetryDelay(options: TaskQueueRetryOptions, failedAttempt: number): number {
  const delay = Math.min(
    options.backoff.maxDelayMs,
    options.backoff.strategy === "fixed"
      ? options.backoff.initialDelayMs
      : options.backoff.initialDelayMs * options.backoff.factor ** Math.max(0, failedAttempt - 1)
  );
  return options.backoff.strategy === "jitter" ? Math.floor(Math.random() * (delay + 1)) : delay;
}

export function serializeTaskQueueState(record: QueuedTask): TaskQueueState {
  const { payload: _payload, result: _result, options, ...state } = structuredClone(record);
  return { ...state, maxAttempts: options.maxAttempts, retry: options.retry };
}

function validateInteger(
  name: string,
  value: unknown,
  min: number,
  max: number
): asserts value is number {
  if (!Number.isSafeInteger(value) || (value as number) < min || (value as number) > max) {
    throw new TypeError(`Task queue ${name} must be an integer from ${min} to ${max}.`);
  }
}
