import type { TaskPayload } from "./runtime/task.ts";

export interface TaskQueueBackoff {
  /** Retry delay strategy. @default "exponential" */
  strategy?: "fixed" | "exponential" | "jitter";
  /** Delay before the first retry, in milliseconds. @default 1000 */
  initialDelayMs?: number;
  /** Exponential multiplier. @default 2 */
  factor?: number;
  /** Upper bound for one retry delay, in milliseconds. @default 30000 */
  maxDelayMs?: number;
}

export interface TaskQueueDefaults {
  /** Total attempts, including the first execution. @default 3 */
  maxAttempts?: number;
  /** Disable automatic retries. @default "always" */
  retry?: "always" | "never";
  /** Start logging failures on this attempt. Errors are always retained where supported. @default 1 */
  logAfterFailures?: number;
  backoff?: TaskQueueBackoff;
}

export interface TaskQueueStorageConfig extends TaskQueueDefaults {
  driver: "storage";
  storage?: {
    driver?: "fs" | "fs-lite";
    /** Persistent directory dedicated to queue records and the worker lock. */
    base?: string;
  };
  /** Poll interval used to discover due work. @default 1000 */
  pollIntervalMs?: number;
  /** Executing lease duration. Renewed while the task executes. @default 30000 */
  leaseDurationMs?: number;
}

export interface TaskQueueVercelConfig extends TaskQueueDefaults {
  driver: "vercel-queue";
}

export type TaskQueueConfig = TaskQueueStorageConfig | TaskQueueVercelConfig;

export interface EnqueueTaskOptions extends TaskQueueDefaults {
  /** Stable identifier, also used as the provider idempotency key. */
  id?: string;
  /** Total executions, including the first. @default 3 */
  maxAttempts?: number;
  /** Delay before the first execution, in milliseconds. @default 0 */
  delayMs?: number;
}

export interface TaskQueueRetryOptions {
  maxAttempts: number;
  retry: "always" | "never";
  logAfterFailures: number;
  backoff: Required<TaskQueueBackoff>;
}

export type TaskQueueResolvedInput = TaskQueueRetryOptions & { delayMs: number };

export type QueuedTaskStatus = "pending" | "executing" | "retrying" | "succeeded" | "failed";

export interface QueuedTaskError {
  name: string;
  message: string;
  stack?: string;
  fatal: boolean;
}

export interface QueuedTaskAttempt {
  number: number;
  status: "executing" | "failed" | "succeeded";
  startedAt: string;
  finishedAt?: string;
  error?: QueuedTaskError;
}

export interface QueuedTaskLease {
  workerId: string;
  token: string;
  expiresAt: number;
}

export interface QueuedTask {
  id: string;
  name: string;
  payload: TaskPayload;
  status: QueuedTaskStatus;
  options: TaskQueueResolvedInput;
  createdAt: string;
  updatedAt: string;
  attempts: QueuedTaskAttempt[];
  availableAt: string;
  lease?: QueuedTaskLease;
  result?: unknown;
  error?: QueuedTaskError;
}

/** Inspection omits payloads and results. Provider history is limited to data exposed by that provider. */
export type TaskQueueState = Omit<QueuedTask, "payload" | "result" | "options"> & {
  maxAttempts: number;
  retry: "always" | "never";
};

export type QueuedTaskReceipt = Pick<QueuedTask, "id" | "name" | "status">;

export interface TaskQueueQuery {
  /** Exact declared task name. */
  name?: string;
  /** Provider status. Native providers may support only a subset. */
  status?: QueuedTaskStatus;
  /** Maximum records. Providers may impose a lower page-size limit. */
  limit?: number;
}

export interface TaskQueueInput {
  id: string;
  name: string;
  payload: TaskPayload;
  options: Omit<EnqueueTaskOptions, "id">;
}

/** Provider delivery metadata mapped to Nitro's SDK-independent contract. */
export interface TaskDeliveryMetadata {
  deliveryCount: number;
  topic?: string;
}

export type TaskRetryDirective =
  | { afterSeconds: number; experimental_handoff?: boolean }
  | { acknowledge: true };

export type TaskRetryHandler = (
  error: unknown,
  metadata: TaskDeliveryMetadata
) => TaskRetryDirective | void | undefined;
