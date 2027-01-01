import type { TaskQueueVercelConfig } from "nitro/types";
import { Queue } from "@vercel/queue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createVercelTaskDriver,
  deliverVercelTaskQueueMessage,
  retryVercelTask,
  VercelTaskError,
} from "../../src/runtime/internal/queue/_vercel.ts";
import type { VercelTaskMessage } from "../../src/runtime/internal/queue/_vercel-types.ts";
import type { ExecuteQueuedTask } from "../../src/runtime/internal/queue/_driver.ts";
import { TaskRetryError } from "../../src/runtime/internal/queue/_errors.ts";

const { send } = vi.hoisted(() => ({
  send: vi.fn(async (_topic: string, _message: unknown, _options: unknown) => ({
    messageId: "message-1",
  })),
}));
vi.mock("@vercel/queue", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@vercel/queue")>()),
  send,
}));

const config: TaskQueueVercelConfig = {
  driver: "vercel-queue",
  maxAttempts: 3,
  logAfterFailures: 2,
  backoff: { strategy: "fixed", initialDelayMs: 1250 },
};
let requests: { url: string; body?: string; method?: string }[];
let fetchMock: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  requests = [];
  send.mockClear();
  fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    requests.push({
      url: String(input),
      body: init?.body ? String(init.body) : undefined,
      method: init?.method,
    });
    return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
  });
});

afterEach(() => {
  fetchMock.mockRestore();
  vi.restoreAllMocks();
});

describe("Vercel queue SDK boundary", () => {
  it("enqueues a cloned payload with stable idempotency and normalized timing", async () => {
    const driver = createVercelTaskDriver(config, vi.fn());
    const payload = { value: 1 };
    await expect(
      driver.enqueue({
        id: "report-1",
        name: "retry",
        payload,
        options: { delayMs: 1200, maxAttempts: 2 },
      })
    ).resolves.toEqual({ id: "report-1", name: "retry", status: "pending" });
    payload.value = 2;
    const [topic, message, options] = send.mock.calls[0]!;
    expect(topic).toBe("__nitro_task_queue");
    expect(message).toMatchObject({
      __nitro_task_queue: 1,
      id: "report-1",
      name: "retry",
      payload: { value: 1 },
      options: { delayMs: 1200, maxAttempts: 2 },
    });
    expect(options).toEqual({ delaySeconds: 2, idempotencyKey: "report-1" });
    await expect(driver.inspect("report-1")).rejects.toThrow("no general per-job inspection API");
    await expect(driver.list({ name: "retry", limit: 10 })).rejects.toThrow(
      "no general job listing API"
    );
  });

  it("runs a reserved delivery and acknowledges it through the real SDK callback", async () => {
    const execute = vi.fn().mockResolvedValue({ ok: true });
    const callback = callbackFor(execute);
    const response = await callback(request(taskMessage(), 1));
    expect(response.status).toBe(200);
    expect(execute).toHaveBeenCalledWith(
      "retry",
      { value: "persisted" },
      { id: "message-1", attempt: 1, maxAttempts: 3 }
    );
    expect(requests).toHaveLength(1);
    expect(requests[0]!.url).toContain("/lease/receipt-1");
    expect(requests[0]!.method).toBe("DELETE");
  });

  it("maps retries to the installed SDK's afterSeconds directive without mutation", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const error = new Error("transient");
    const execute = vi.fn().mockRejectedValue(error);
    const retry = vi.fn((error: unknown, metadata: { deliveryCount: number; topicName: string }) =>
      retryVercelTask(error, {
        deliveryCount: metadata.deliveryCount,
        topic: metadata.topicName,
      })
    );
    const callback = callbackFor(execute, retry);
    await expect(callback(request(taskMessage(), 2))).resolves.toHaveProperty("status", 200);
    expect(retry).toHaveReturnedWith({ afterSeconds: 2 });
    expect(requests).toHaveLength(1);
    expect(requests[0]!.url).toContain("/lease/receipt-1");
    expect(requests[0]!.method).toBe("PATCH");
    expect(requests[0]!.body).toContain('"visibilityTimeoutSeconds":2');
    expect(error).not.toHaveProperty("afterSeconds");
    expect(error).not.toHaveProperty("retryAfterSeconds");
  });

  it("acknowledges fatal and exhausted task errors while preserving handler errors", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const execute = vi.fn().mockImplementation(async (_name, _payload, metadata) => {
      throw metadata.attempt === 3 ? new Error("last failure") : new TaskRetryError("fatal");
    });
    const callback = callbackFor(execute);
    expect((await callback(request(taskMessage(), 1))).status).toBe(200);
    expect((await callback(request(taskMessage(), 3))).status).toBe(200);
    expect(requests.map(({ url }) => url)).toHaveLength(2);
    expect(
      requests.every(({ url, method }) => url.includes("/lease/receipt-1") && method === "DELETE")
    ).toBe(true);
    expect(retryVercelTask(new Error("unrelated"), { deliveryCount: 1 })).toBeUndefined();
  });

  it("rejects malformed reserved messages and preserves unrelated topic delivery", async () => {
    const execute = vi.fn();
    expect(
      await deliverVercelTaskQueueMessage(
        { topic: "other:task" },
        execute,
        { deliveryCount: 1 },
        config
      )
    ).toBe(false);
    await expect(
      deliverVercelTaskQueueMessage(
        { __nitro_task_queue: 1, id: "bad", payload: {} },
        execute,
        { deliveryCount: 1 },
        config
      )
    ).rejects.toThrow("invalid reserved");
    const original = taskMessage();
    const tooMany = { ...original, options: { ...original.options, maxAttempts: 1 } };
    await expect(
      deliverVercelTaskQueueMessage(tooMany, execute, { deliveryCount: 2 }, config)
    ).rejects.toBeInstanceOf(VercelTaskError);
    await expect(
      deliverVercelTaskQueueMessage(original, execute, { deliveryCount: 1, topic: "other" }, config)
    ).rejects.toThrow("unexpected Vercel topic");
    expect(execute).not.toHaveBeenCalled();
    await expect(
      deliverVercelTaskQueueMessage(original, execute, { deliveryCount: 0 }, config)
    ).rejects.toThrow("valid task delivery count");
  });
});

function callbackFor(
  execute: ExecuteQueuedTask,
  retry: (
    error: unknown,
    metadata: { deliveryCount: number; topicName: string }
  ) => ReturnType<typeof retryVercelTask> = (error, metadata) =>
    retryVercelTask(error, {
      deliveryCount: metadata.deliveryCount,
      topic: metadata.topicName,
    })
) {
  const queue = new Queue({
    deploymentId: "deployment-test",
    region: "iad1",
    token: "test-token",
    resolveBaseUrl: () => new URL("http://queue.test"),
  });
  return queue.handleCallback(
    async (message, metadata) => {
      const handled = await deliverVercelTaskQueueMessage(
        message,
        execute,
        { deliveryCount: metadata.deliveryCount, topic: metadata.topicName },
        config
      );
      expect(handled).toBe(true);
    },
    { retry }
  );
}

function request(message: VercelTaskMessage, deliveryCount: number) {
  return new Request("http://localhost/_vercel/queue", {
    method: "POST",
    headers: {
      "ce-type": "com.vercel.queue.v2beta",
      "ce-vqsqueuename": "__nitro_task_queue",
      "ce-vqsconsumergroup": "nitro-test",
      "ce-vqsmessageid": "message-1",
      "ce-vqsreceipthandle": "receipt-1",
      "ce-vqsdeliverycount": String(deliveryCount),
      "content-type": "application/json",
    },
    body: JSON.stringify(message),
  });
}

function taskMessage(): VercelTaskMessage {
  return {
    __nitro_task_queue: 1,
    id: "message-1",
    name: "retry",
    payload: { value: "persisted" },
    options: {
      delayMs: 0,
      maxAttempts: 3,
      retry: "always",
      logAfterFailures: 2,
      backoff: { strategy: "fixed", initialDelayMs: 1250, factor: 2, maxDelayMs: 30_000 },
    },
  };
}
