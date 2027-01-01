import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { execa } from "execa";
import { getRandomPort } from "get-port-please";
import { join } from "pathe";
import { isWindows } from "std-env";
import { describe, expect, test } from "vitest";
import type { TaskQueueState } from "nitro/types";
import { waitForServer } from "../presets/_wait-for-server.ts";

const { createBuilder } = (await import(
  process.env.NITRO_VITE_PKG || "vite"
)) as typeof import("vite");
const rootDir = fileURLToPath(new URL("./queue-fixture", import.meta.url));

describe("persistent task queue", { concurrent: false }, () => {
  test.skipIf(isWindows)(
    "persists retries and drains the worker from a real production server",
    async () => {
      const tmpDir = await mkdtemp(join(tmpdir(), "nitro-queue-vite-"));
      const logFile = join(tmpDir, "queue.log");
      await writeFile(logFile, "");
      let child: ReturnType<typeof execa> | undefined;
      const originalCwd = process.cwd();
      try {
        process.chdir(rootDir);
        const builder = await createBuilder({
          root: rootDir,
          logLevel: "warn",
          nitro: { preset: "node-server", output: { dir: join(tmpDir, "output") } },
        });
        await builder.buildApp();
        const port = await getRandomPort();
        child = execa(process.execPath, [join(tmpDir, "output/server/index.mjs")], {
          cwd: rootDir,
          env: {
            NODE_ENV: "production",
            NITRO_TEST_QUEUE_LOG: logFile,
            NITRO_PORT: String(port),
            PORT: String(port),
            NITRO_HOST: "127.0.0.1",
          },
          all: true,
          extendEnv: false,
          reject: false,
        });
        await waitForServer(`http://127.0.0.1:${port}/`, child.nodeChildProcess).catch((error) => {
          throw new Error(`${error.message}\n${child?.all}`, { cause: error });
        });
        const response = await fetch(`http://127.0.0.1:${port}/api/queue`);
        expect({ status: response.status, output: child.all }).toMatchObject({ status: 200 });
        const state = (await response.json()) as {
          id: string;
          task: TaskQueueState;
          listed: TaskQueueState[];
        };
        expect(state.task).toMatchObject({
          name: "retry",
          status: "succeeded",
          maxAttempts: 2,
        });
        expect(state.task.attempts).toHaveLength(2);
        expect(state.task.attempts[0]).toMatchObject({ number: 1, status: "failed" });
        expect(state.task.attempts[1]).toMatchObject({ number: 2, status: "succeeded" });
        expect("payload" in state.task).toBe(false);
        expect("result" in state.task).toBe(false);
        expect(state.listed).toHaveLength(1);
        child.kill("SIGTERM");
        await child;
        expect(child.nodeChildProcess.exitCode).toBe(0);
        expect(child.stdout).not.toContain("unhandledRejection");
        const events = (await readFile(logFile, "utf8")).trim().split("\n");
        expect(events).toHaveLength(3);
        expect(events[0]).toBe(`${state.id}:1`);
        expect(events[1]).toBe(`${state.id}:2`);
        expect(events[2]).toBe("closed");
      } finally {
        process.chdir(originalCwd);
        child?.kill("SIGKILL");
        await rm(tmpDir, { recursive: true, force: true });
        await rm(join(rootDir, ".data"), { recursive: true, force: true });
        await rm(join(rootDir, "node_modules/.nitro"), { recursive: true, force: true });
      }
    },
    60_000
  );
});
