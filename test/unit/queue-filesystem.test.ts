import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { afterEach, expect, it } from "vitest";

const children = new Set<ReturnType<typeof spawn>>();

afterEach(async () => {
  const cleanup = [...children].map(
    (child) =>
      new Promise<void>((resolve) => {
        if (child.exitCode !== null || child.signalCode !== null) {
          resolve();
          return;
        }
        child.once("exit", () => resolve());
        child.kill("SIGKILL");
      })
  );
  await Promise.all(cleanup);
  children.clear();
});

it(
  "recovers a real filesystem lease in a second process after SIGKILL",
  { timeout: 25_000 },
  async () => {
    const fixture = fileURLToPath(
      new URL("./fixtures/queue-filesystem-recovery.ts", import.meta.url)
    );
    const child = spawn(
      process.execPath,
      ["--experimental-strip-types", "--no-warnings=ExperimentalWarning", fixture],
      { stdio: ["ignore", "pipe", "pipe"] }
    );
    children.add(child);
    const stdout: string[] = [];
    const stderr: string[] = [];
    child.stdout?.on("data", (chunk) => stdout.push(String(chunk)));
    child.stderr?.on("data", (chunk) => stderr.push(String(chunk)));
    const code = await new Promise<number | null>((resolve, reject) => {
      child.once("error", reject);
      child.once("exit", (code) => resolve(code));
    });
    expect({ code, stderr: stderr.join("") }).toEqual({ code: 0, stderr: "" });
    const result = JSON.parse(stdout.join(""));
    expect(result.ok).toBe(true);
    expect(result.events.record.status).toBe("succeeded");
    expect(result.events.executions).toEqual([{ id: "restart-job", attempt: 2, maxAttempts: 3 }]);
  }
);
