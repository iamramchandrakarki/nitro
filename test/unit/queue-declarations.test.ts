import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { execa } from "execa";
import { join } from "pathe";
import { afterEach, describe, expect, it } from "vitest";

const directories: string[] = [];
const rootDir = fileURLToPath(new URL("../..", import.meta.url));

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true }))
  );
});

describe("public task queue declarations", () => {
  it("compiles a consumer without resolving the optional Vercel SDK", async () => {
    const directory = await mkdtemp(join(tmpdir(), "nitro-queue-types-"));
    directories.push(directory);
    const consumer = join(directory, "consumer.ts");
    await writeFile(
      consumer,
      `import {
  TaskQueueCapabilityError,
  TaskRetryError,
  type TaskDeliveryMetadata,
  type TaskQueueConfig,
  type TaskQueueExecutionMetadata,
} from "nitro/queue";

const configs: TaskQueueConfig[] = [{ driver: "storage" }, { driver: "vercel-queue" }];
const metadata: TaskDeliveryMetadata = { deliveryCount: 1 };
const execution: TaskQueueExecutionMetadata = { id: "job-1", attempt: 1, maxAttempts: 3 };
const storageOnly: TaskQueueConfig = { driver: "storage", storage: { driver: "fs" } };
void [configs, metadata, execution, storageOnly, TaskQueueCapabilityError, TaskRetryError];
`
    );
    const config = join(directory, "tsconfig.json");
    await writeFile(
      config,
      JSON.stringify({
        compilerOptions: {
          paths: {
            "nitro/queue": [join(rootDir, "src/types/runtime/queue.ts")],
            "@vercel/queue": [join(directory, "uninstalled-vercel-queue.d.ts")],
          },
          lib: ["ES2022"],
          allowImportingTsExtensions: true,
          strict: true,
          noEmit: true,
          skipLibCheck: false,
          types: [],
          target: "ES2022",
          module: "ESNext",
          moduleResolution: "Bundler",
        },
        include: [consumer],
      })
    );
    const result = await execa(
      process.execPath,
      [join(rootDir, "node_modules/typescript/bin/tsc"), "--project", config],
      { reject: false }
    );
    expect({ exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr }).toEqual({
      exitCode: 0,
      stdout: "",
      stderr: "",
    });
  });
});
