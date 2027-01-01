import { mkdir, open, readFile, rename, unlink } from "node:fs/promises";
import { join } from "pathe";

export interface FileWorkerLock {
  heartbeat(): Promise<void>;
  release(): Promise<void>;
}

export async function acquireFileWorkerLock(
  base: string,
  options: { leaseDurationMs: number; now?: () => number }
): Promise<FileWorkerLock> {
  await mkdir(base, { recursive: true });
  const path = join(base, "worker-owner.json");
  const token = crypto.randomUUID();
  const now = options.now || Date.now;
  let released = false;
  await createOwnerFile(path, token, now, options.leaseDurationMs);

  return {
    async heartbeat() {
      if (released) throw new Error("The Nitro task worker lock was released.");
      const owner = await readOwner(path);
      if (owner?.token !== token || owner.pid !== process.pid) {
        throw new Error("The Nitro task worker lost its filesystem lock; refusing to poll.");
      }
      await writeOwner(path, token, now() + options.leaseDurationMs);
    },
    async release() {
      if (released) return;
      released = true;
      const owner = await readOwner(path).catch(() => undefined);
      if (owner?.token === token) await unlink(path).catch(() => {});
    },
  };
}

async function createOwnerFile(
  path: string,
  token: string,
  now: () => number,
  leaseDurationMs: number
) {
  for (let attempt = 0; attempt < 3; attempt++) {
    let previous: { token?: string; pid?: number; until?: number } | undefined;
    try {
      const handle = await open(path, "wx");
      try {
        await handle.writeFile(
          JSON.stringify({ token, pid: process.pid, until: now() + leaseDurationMs })
        );
      } finally {
        await handle.close();
      }
      return;
    } catch (error) {
      if ((error as { code?: string }).code !== "EEXIST") throw error;
      previous = await readOwner(path).catch(() => undefined);
      if (previous && (previous.until ?? 0) > now()) {
        if (previous.pid === process.pid) {
          throw new Error(
            `Another Nitro task worker in this process owns ${path}. Only one worker may run per storage directory.`
          );
        }
        const until = previous.until ?? 0;
        await new Promise((resolve) => setTimeout(resolve, Math.max(1, until - now() + 1)));
        continue;
      }
      try {
        await rename(path, `${path}.stale-${token}`);
      } catch (error) {
        if ((error as { code?: string }).code !== "ENOENT") throw error;
      }
    }
  }
  throw new Error(`Could not acquire or recover the Nitro task worker lock at ${path}.`);
}

async function writeOwner(path: string, token: string, until: number) {
  const temporary = `${path}.${token}.tmp`;
  const handle = await open(temporary, "w");
  try {
    await handle.writeFile(JSON.stringify({ token, pid: process.pid, until }));
  } finally {
    await handle.close();
  }
  await rename(temporary, path);
}

async function readOwner(
  path: string
): Promise<{ token?: string; pid?: number; until?: number } | undefined> {
  return JSON.parse(await readFile(path, "utf8"));
}
