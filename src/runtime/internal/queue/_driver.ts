import type {
  TaskDeliveryMetadata,
  TaskQueueExecutionMetadata,
  TaskRetryHandler,
  QueuedTask,
  QueuedTaskReceipt,
  TaskQueueInput,
  TaskQueueQuery,
} from "nitro/types";

export interface TaskQueueStateStore {
  get(id: string): Promise<QueuedTask | null>;
  list(query?: TaskQueueQuery): Promise<QueuedTask[]>;
  put(task: QueuedTask): Promise<void>;
  compareAndSwap(current: QueuedTask, next: QueuedTask): Promise<boolean>;
}

export interface TaskQueueDriver {
  enqueue(input: TaskQueueInput): Promise<QueuedTaskReceipt>;
  inspect(id: string): Promise<QueuedTask | null>;
  list(query?: TaskQueueQuery): Promise<QueuedTask[]>;
  /** Provider-native delivery, unavailable for the polling storage driver. */
  handle?(message: unknown, metadata: TaskDeliveryMetadata): Promise<boolean>;
  retry?: TaskRetryHandler;
  /** Starts a long-running worker. Native provider drivers do not need one. */
  start?(): Promise<void>;
  stop?(): void | Promise<void>;
}

export interface StorageTaskQueueDriver extends TaskQueueDriver {
  start(): Promise<void>;
  stop(): void | Promise<void>;
}

export type ExecuteQueuedTask = (
  name: string,
  payload: QueuedTask["payload"],
  context: TaskQueueExecutionMetadata
) => Promise<unknown>;
