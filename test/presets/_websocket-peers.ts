import { expect } from "vitest";

export async function testWebsocketPeers(url: string) {
  const readState = () => readWebsocketState(url);
  expect(await readState()).toEqual({
    enabled: true,
    peers: [],
    startupEnabled: true,
    startupCount: 0,
    facadePersistent: true,
  });

  const a = await openSocket(url);
  await a.next("ready");
  await expect.poll(async () => (await readState()).peers).toHaveLength(1);
  const first = (await readState()).peers[0];
  const b = await openSocket(url);
  await b.next("ready");
  const connected = await readState();
  expect(connected.peers).toHaveLength(2);
  expect(new Set(connected.peers).size).toBe(2);
  expect(connected.peers).toContain(first);
  expect(connected.facadePersistent).toBe(true);

  a.socket.send("hello");
  await a.next("echo:hello");
  await fetch(`${url}?publish`, { method: "POST" });
  await Promise.all([a.next("broadcast-from-http"), b.next("broadcast-from-http")]);

  await a.close();
  await expect.poll(async () => (await readState()).peers).toHaveLength(1);
  expect((await readState()).peers).not.toContain(first);
  await b.close();
  await expect.poll(async () => (await readState()).peers).toEqual([]);
}

export async function readWebsocketState(url: string): Promise<{
  enabled: boolean;
  peers: string[];
  startupEnabled: boolean;
  startupCount: number;
  facadePersistent: boolean;
}> {
  const response = await fetch(url);
  expect(response.status).toBe(200);
  return await response.json();
}

async function openSocket(url: string) {
  const socket = new WebSocket(url.replace(/^http/, "ws"));
  const messages: string[] = [];
  const waiting = new Map<string, (() => void)[]>();
  const connected = new Promise<void>((resolve, reject) => {
    socket.addEventListener("open", () => resolve(), { once: true });
    socket.addEventListener("error", () => reject(new Error("WebSocket connection failed")), {
      once: true,
    });
  });
  const closed = new Promise<void>((resolve) => {
    socket.addEventListener("close", () => resolve(), { once: true });
  });
  socket.addEventListener("message", (event) => {
    const message = String(event.data);
    messages.push(message);
    for (const notify of waiting.get(message) || []) {
      notify();
    }
    waiting.delete(message);
  });
  await connected;
  return {
    socket,
    closed,
    async next(expected: string) {
      if (messages.includes(expected)) return;
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          reject(new Error(`Timed out waiting for "${expected}"; got ${messages.join(", ")}`));
        }, 5000);
        waiting.set(expected, [
          ...(waiting.get(expected) || []),
          () => {
            clearTimeout(timer);
            resolve();
          },
        ]);
      });
    },
    async close() {
      socket.close();
      await closed;
    },
  };
}
