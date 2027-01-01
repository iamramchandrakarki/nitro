import type {
  TaskDeliveryMetadata,
  TaskRetryDirective,
  TaskQueueVercelConfig,
  TaskQueueRetryOptions,
} from "nitro/types";
import type { ExecuteQueuedTask, TaskQueueDriver } from "./_driver.ts";
import {
  isRetryNever,
  resolveTaskQueueRetryOptions,
  taskError,
  taskRetryDelay,
  validateEnqueueTaskOptions,
} from "./_retry.ts";
import { VERCEL_TASK_MESSAGE, VERCEL_TASK_TOPIC, type VercelTaskMessage } from "./_vercel-types.ts";
import { TaskQueueCapabilityError } from "./_errors.ts";

type Metadata = TaskDeliveryMetadata;
type VercelTaskRetryHandler = (
  error: unknown,
  metadata: Metadata
) => TaskRetryDirective | undefined;

export function createVercelTaskDriver(
  config: TaskQueueVercelConfig,
  execute: ExecuteQueuedTask
): TaskQueueDriver {
  const defaults = resolveTaskQueueRetryOptions(config);
  return {
    handle: (message, metadata) =>
      deliverVercelTaskQueueMessage(message, execute, metadata, config),
    retry: retryVercelTask,
    async enqueue(input) {
      validateEnqueueTaskOptions({ id: input.id, ...input.options });
      const message: VercelTaskMessage = {
        [VERCEL_TASK_MESSAGE]: 1,
        id: input.id,
        name: input.name,
        payload: structuredClone(input.payload),
        options: {
          ...resolveTaskQueueRetryOptions(defaults, input.options),
          delayMs: input.options.delayMs ?? 0,
        },
      };
      const { send } = await import("@vercel/queue");
      await send(VERCEL_TASK_TOPIC, message, {
        delaySeconds: Math.ceil(message.options.delayMs / 1000),
        idempotencyKey: input.id,
      });
      return { id: input.id, name: input.name, status: "pending" };
    },
    async inspect() {
      throw new TaskQueueCapabilityError(
        "Vercel Queues has no general per-job inspection API. Use the storage driver for inspectTask/listQueuedTasks."
      );
    },
    async list() {
      throw new TaskQueueCapabilityError(
        "Vercel Queues has no general job listing API. Use the storage driver for inspectTask/listQueuedTasks."
      );
    },
  };
}

export function isVercelTaskMessage(message: unknown): message is VercelTaskMessage {
  const value = message as Partial<VercelTaskMessage> | null;
  return (
    value?.[VERCEL_TASK_MESSAGE] === 1 &&
    typeof value.id === "string" &&
    typeof value.name === "string" &&
    typeof value.options === "object" &&
    typeof value.payload === "object" &&
    value.payload !== null &&
    !Array.isArray(value.payload)
  );
}

export async function deliverVercelTaskQueueMessage(
  message: unknown,
  execute: ExecuteQueuedTask,
  metadata: Metadata,
  config: TaskQueueVercelConfig
): Promise<boolean> {
  if (!isVercelTaskMessage(message)) {
    if (hasVercelTaskMarker(message)) {
      throw new Error("Received an invalid reserved __nitro_task_queue delivery.");
    }
    return false;
  }
  const options = resolveTaskQueueRetryOptions(config, message.options);
  validateDelivery(metadata, options);
  try {
    await execute(message.name, message.payload, {
      id: message.id,
      attempt: metadata.deliveryCount,
      maxAttempts: options.maxAttempts,
    });
  } catch (cause) {
    throw new VercelTaskError(cause, message.id, options);
  }
  return true;
}

export const retryVercelTask: VercelTaskRetryHandler = (error, metadata) => {
  if (!(error instanceof VercelTaskError)) return;
  const task = error;
  const options = task.options;
  const failure = metadata.deliveryCount;
  const fatal = isRetryNever(task.cause);
  if (failure >= options.logAfterFailures) {
    try {
      console.error(
        `[nitro] Queued task ${task.taskId} failed attempt ${failure}/${options.maxAttempts}.`,
        taskError(task.cause, fatal)
      );
    } catch {}
  }
  if (options.retry === "never" || fatal || failure >= options.maxAttempts) {
    return { acknowledge: true };
  }
  return { afterSeconds: Math.ceil(taskRetryDelay(options, failure) / 1000) };
};

export class VercelTaskError extends Error {
  readonly taskId: string;
  readonly options: TaskQueueRetryOptions;

  constructor(cause: unknown, taskId: string, options: TaskQueueRetryOptions) {
    super(taskError(cause).message, { cause });
    this.name = "VercelTaskError";
    this.taskId = taskId;
    this.options = options;
  }
}

function validateDelivery(metadata: Metadata, options: TaskQueueRetryOptions) {
  if (metadata.topic !== undefined && metadata.topic !== VERCEL_TASK_TOPIC) {
    throw new TaskQueueCapabilityError("Received a task delivery from an unexpected Vercel topic.");
  }
  if (!Number.isSafeInteger(metadata.deliveryCount) || metadata.deliveryCount < 1) {
    throw new TaskQueueCapabilityError("Vercel did not provide a valid task delivery count.");
  }
  if (metadata.deliveryCount > options.maxAttempts) {
    throw new VercelTaskError(
      new TaskQueueCapabilityError(
        "Vercel delivered this task beyond its configured attempt limit."
      ),
      "unknown",
      { ...options, retry: "never", maxAttempts: 1 }
    );
  }
}

function hasVercelTaskMarker(message: unknown) {
  return (
    typeof message === "object" &&
    message !== null &&
    VERCEL_TASK_MESSAGE in message &&
    (message as Record<string, unknown>)[VERCEL_TASK_MESSAGE] === 1
  );
}
