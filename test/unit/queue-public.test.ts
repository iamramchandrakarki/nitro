import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const handle = vi.fn();
  const retryVercelTask = vi.fn();
  return {
    handle,
    retryVercelTask,
    getTaskQueueDriver: vi.fn(async () => ({ handle })),
  };
});

vi.mock("#nitro/virtual/task-queue", () => ({ queueConfig: { driver: "vercel-queue" } }));
vi.mock("#nitro/virtual/tasks", () => ({ tasks: {} }));
vi.mock("../../src/runtime/internal/queue/_runtime.ts", () => ({
  getTaskQueueDriver: mocks.getTaskQueueDriver,
}));
vi.mock("../../src/runtime/internal/queue/_vercel.ts", () => ({
  retryVercelTask: mocks.retryVercelTask,
}));

import {
  __handleVercelTaskQueueMessage,
  __retryVercelTaskQueueMessage,
} from "../../src/runtime/task.ts";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("Vercel task queue callbacks", () => {
  it("forwards delivery and retry arguments without changing their shape", async () => {
    const message = { __nitro_task_queue: 1 };
    const metadata = { deliveryCount: 2 };
    const error = new Error("failed");
    mocks.handle.mockResolvedValue(true);
    mocks.retryVercelTask.mockReturnValue({ afterSeconds: 3 });

    await expect(__handleVercelTaskQueueMessage(message, metadata)).resolves.toBe(true);
    expect(mocks.handle).toHaveBeenCalledWith(message, metadata);

    expect(__retryVercelTaskQueueMessage(error, metadata)).toEqual({ afterSeconds: 3 });
    expect(mocks.retryVercelTask).toHaveBeenCalledWith(error, metadata);
  });
});
