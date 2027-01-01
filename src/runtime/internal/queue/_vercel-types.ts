import type { TaskPayload, TaskQueueRetryOptions } from "nitro/types";

export const VERCEL_TASK_TOPIC = "__nitro_task_queue";
export const VERCEL_TASK_MESSAGE = "__nitro_task_queue";

export interface VercelTaskMessage {
  __nitro_task_queue: 1;
  id: string;
  name: string;
  payload: TaskPayload;
  options: TaskQueueRetryOptions & { delayMs: number };
}
