import type {
  EnqueueTaskOptions,
  QueuedTaskReceipt,
  TaskPayload,
  TaskQueueQuery,
  TaskQueueState,
} from "nitro/types";
import { getTaskQueueDriver } from "./internal/queue/_runtime.ts";
import { tasks } from "#nitro/virtual/tasks";
import { serializeTaskQueueState } from "./internal/queue/_retry.ts";
import { TaskQueueCapabilityError } from "./internal/queue/_errors.ts";

/** @experimental Enqueue an existing named task without running it in the caller. */
export async function enqueueTask(
  name: string,
  payload: TaskPayload = {},
  options: EnqueueTaskOptions = {}
): Promise<QueuedTaskReceipt> {
  validateTask(name);
  const driver = await getTaskQueueDriver();
  return driver.enqueue({
    id: options.id || crypto.randomUUID(),
    name,
    payload: structuredClone(payload),
    options,
  });
}

/** @experimental Inspect persisted task metadata. Payloads and results are not returned. */
export async function inspectTask(id: string): Promise<TaskQueueState | null> {
  if (!id) throw new TypeError("A task queue id is required.");
  const record = await (await getTaskQueueDriver()).inspect(id);
  return record ? serializeTaskQueueState(record) : null;
}

/** @experimental List task metadata supported by the configured queue provider. */
export async function listQueuedTasks(query: TaskQueueQuery = {}): Promise<TaskQueueState[]> {
  if (
    query.limit !== undefined &&
    (!Number.isSafeInteger(query.limit) || query.limit < 1 || query.limit > 1000)
  ) {
    throw new TypeError("Task queue list limit must be an integer from 1 to 1000.");
  }
  const records = await (await getTaskQueueDriver()).list(query);
  return records.map((record) => serializeTaskQueueState(record));
}

function validateTask(name: string) {
  if (!Object.hasOwn(tasks, name)) {
    throw new TaskQueueCapabilityError(`Task \`${name}\` is not available.`);
  }
  if (!tasks[name].resolve) {
    throw new TaskQueueCapabilityError(`Task \`${name}\` is not implemented.`);
  }
}

export { TaskQueueCapabilityError };
export { TaskRetryError } from "./internal/queue/_errors.ts";
