import { expectTypeOf, test } from "vitest";
import type { TaskQueueConfig } from "../../src/types/task-queue.ts";
import type {
  __handleVercelTaskQueueMessage,
  __retryVercelTaskQueueMessage,
} from "../../src/runtime/task.ts";

// This checks only the intentional public API exclusion, not runtime provider support.
// @ts-expect-error Nitro does not expose a Cloudflare task queue configuration type.
import type { TaskQueueCloudflareConfig } from "../../src/types/index.ts";

test("task queue config exposes only supported provider configurations", () => {
  expectTypeOf<TaskQueueConfig["driver"]>().toEqualTypeOf<"storage" | "vercel-queue">();
  expectTypeOf({ driver: "storage" } as const).toMatchTypeOf<TaskQueueConfig>();
  expectTypeOf({ driver: "vercel-queue" } as const).toMatchTypeOf<TaskQueueConfig>();

  // This is a public type-system exclusion, not an assertion about runtime dispatch.
  // @ts-expect-error Cloudflare is not a supported task queue config.
  const unsupported: TaskQueueConfig = { driver: "cloudflare" };
  void unsupported;
});

test("Vercel callbacks expose only the metadata and retry contract Nitro uses", () => {
  type Metadata = { deliveryCount: number; topic?: string };
  type RetryDirective =
    | { afterSeconds: number; experimental_handoff?: boolean }
    | { acknowledge: true };

  expectTypeOf<Parameters<typeof __handleVercelTaskQueueMessage>[1]>().toMatchTypeOf<Metadata>();
  expectTypeOf<Parameters<typeof __retryVercelTaskQueueMessage>[0]>().toBeUnknown();
  expectTypeOf<Parameters<typeof __retryVercelTaskQueueMessage>[1]>().toMatchTypeOf<Metadata>();
  expectTypeOf<ReturnType<typeof __retryVercelTaskQueueMessage>>().toEqualTypeOf<
    RetryDirective | void | undefined
  >();
});
