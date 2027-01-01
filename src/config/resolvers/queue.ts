import type { Nitro, NitroHooks, NitroOptions, TaskQueueConfig } from "nitro/types";
import { mergeHooks } from "hookable";
import { join } from "pathe";
import { ensureDep, missingDepError } from "../../utils/dep.ts";
import { resolveTaskQueueRetryOptions } from "../../runtime/internal/queue/_retry.ts";
import { VERCEL_TASK_TOPIC } from "../../runtime/internal/queue/_vercel-types.ts";

export async function resolveTaskQueueOptions(options: NitroOptions): Promise<void> {
  const queue = options.queue;
  if (!queue) return;
  validateTaskQueueDefaults(queue);
  if (queue.driver === "storage") {
    if (
      !options.preset ||
      !/^(?:standard|node(?:-|$)|bun|deno|nitro-(?:dev|serve))/.test(options.preset) ||
      options.node === false
    ) {
      throw new Error(
        `The filesystem task queue requires a Node-compatible long-running preset; "${options.preset}" is not supported.`
      );
    }
    options.queue = {
      ...queue,
      storage: {
        driver: queue.storage?.driver ?? "fs-lite",
        base: join(options.rootDir, queue.storage?.base ?? ".data/nitro/queue"),
      },
      pollIntervalMs: queue.pollIntervalMs ?? 1000,
      leaseDurationMs: queue.leaseDurationMs ?? 30_000,
    };
  } else if (queue.driver === "vercel-queue") {
    if (options.preset !== "vercel" && options.preset !== "vercel-dev") {
      throw new Error('The "vercel-queue" task queue requires the Vercel preset.');
    }
    configureVercelTaskQueue(options);
  } else {
    throw new Error(
      `Unsupported task queue driver: ${JSON.stringify((queue as { driver: unknown }).driver)}. Use "storage" or "vercel-queue".`
    );
  }
}

function validateTaskQueueDefaults(queue: TaskQueueConfig): void {
  resolveTaskQueueRetryOptions(queue);
  if (queue.driver !== "storage") return;
  for (const [name, value, minimum] of [
    ["pollIntervalMs", queue.pollIntervalMs ?? 1000, 1],
    ["leaseDurationMs", queue.leaseDurationMs ?? 30_000, 100],
  ] as const) {
    if (!Number.isSafeInteger(value) || value < minimum || value > 2_147_483_647) {
      throw new TypeError(
        `Task queue ${name} must be a positive integer of at least ${minimum}ms.`
      );
    }
  }
  if (typeof queue.storage?.base === "string" && !queue.storage.base.trim()) {
    throw new TypeError("Task queue storage.base must be a non-empty directory path.");
  }
}

function configureVercelTaskQueue(options: NitroOptions): void {
  options.vercel ??= {};
  options.vercel.queues ??= { triggers: [] };
  if (!options.vercel.queues.triggers.some(({ topic }) => topic === VERCEL_TASK_TOPIC)) {
    options.vercel.queues.triggers.push({ topic: VERCEL_TASK_TOPIC });
  }
  options.hooks = mergeHooks<NitroHooks>(options.hooks, {
    "build:before": async (nitro: Nitro) => {
      const dep = {
        id: "@vercel/queue" as const,
        dir: nitro.options.rootDir,
        deps: nitro.options.deps,
        projectOnly: true,
      };
      const resolved = await ensureDep(dep);
      if (!resolved) throw missingDepError(dep);
      nitro.options.alias["@vercel/queue"] = resolved;
    },
  });
}
