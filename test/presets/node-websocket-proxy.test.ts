import type { Nitro } from "nitro/types";
import type { Server } from "srvx";
import { spawn } from "node:child_process";
import { join } from "node:path";
import { createServer } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { serve } from "crossws/server/node";
import { build, createNitro, loadOptions } from "nitro/builder";
import { waitForServer } from "./_wait-for-server.ts";

describe.skipIf(process.env.NITRO_BUILDER === "vite")("node WebSocket proxy route rules", () => {
  let nitro: Nitro | undefined;
  let upstream: Server;
  let child: ReturnType<typeof spawn>;
  let serverURL: string;
  let baseURL: string;
  let logs = "";
  const errors: unknown[] = [];
  let upstreamRequests = 0;
  const onUnhandled = (error: unknown) => errors.push(error);
  const onException = (error: unknown) => errors.push(error);

  beforeAll(async () => {
    process.on("unhandledRejection", onUnhandled);
    process.on("uncaughtExceptionMonitor", onException);
    upstream = serve({
      fetch() {
        upstreamRequests++;
        return new Response("Not Found", { status: 404 });
      },
      websocket: {
        resolve(request) {
          return {
            open(peer) {
              peer.send(
                JSON.stringify({
                  url: request.url,
                  authorization: request.headers.get("authorization"),
                  cookie: request.headers.get("cookie"),
                  connection: request.headers.get("connection"),
                  upgrade: request.headers.get("upgrade"),
                  extra: request.headers.get("x-proxy-test"),
                  forwarded: request.headers.get("x-proxy-extra"),
                })
              );
            },
            message(peer, message) {
              peer.send(`upstream:${message.text()}`);
            },
          };
        },
      },
      hostname: "127.0.0.1",
      port: 0,
      silent: true,
    });
    await upstream.ready();
    const upstreamURL = new URL(upstream.url!);
    process.env.TEST_WS_HTTP_PROXY_TARGET = `${upstreamURL.href}echo/**`;
    upstreamURL.protocol = "ws:";
    const target = `${upstreamURL.href}echo/**`;
    process.env.TEST_WS_PROXY_TARGET = target;
    const rootDir = join(import.meta.dirname, "fixtures/websocket-proxy");
    nitro = await createNitro(
      await loadOptions(
        {
          preset: "node-server",
          compatibilityDate: "2026-01-01",
          rootDir,
          serverEntry: join(import.meta.dirname, "fixtures/websocket-proxy.ts"),
          handlers: [
            {
              route: "/_direct/**",
              ws: true,
              handler: join(import.meta.dirname, "fixtures/websocket-proxy-direct.ts"),
            },
          ],
          features: { websocket: true },
          routeRules: {
            "/internal/**": {
              proxy: { to: "/_direct/**", headers: { "x-proxy-extra": "forwarded" } },
            },
            "/internal-filtered/**": {
              proxy: {
                to: "/_direct/**",
                forwardHeaders: ["x-proxy-test", "x-client-secret"],
                filterHeaders: ["cookie", "authorization", "x-client-secret"],
                headers: { "x-proxy-extra": "forwarded" },
              },
            },
            "/external/**": {
              proxy: { to: "{{TEST_WS_PROXY_TARGET}}", headers: { "x-proxy-extra": "forwarded" } },
            },
            "/external-http/**": {
              proxy: { to: "{{TEST_WS_HTTP_PROXY_TARGET}}" },
            },
            "/filtered/**": {
              proxy: { to: "{{TEST_WS_PROXY_TARGET}}", filterHeaders: ["cookie", "authorization"] },
            },
            "/invalid/**": { proxy: "ftp://example.com/ws" },
            "/port/**": { proxy: "ws://example.com:99999/ws" },
            "/missing/**": { proxy: { to: "" } },
            "/malformed/**": { proxy: "{{TEST_MISSING_WS_TARGET}}" },
          },
        },
        {
          c12: {
            configFile: "websocket-proxy-disabled.config",
            rcFile: "websocket-proxy-disabled.rc",
            globalRc: false,
            packageJson: false,
          },
          dotenv: false,
        }
      )
    );
    await build(nitro);
    serverURL = join(nitro.options.output.serverDir, "index.mjs");
    await nitro.close();
    nitro = undefined;

    const port = await reservePort();
    child = spawn(process.execPath, [serverURL], {
      cwd: rootDir,
      env: { ...process.env, NITRO_PORT: String(port), NITRO_HOST: "127.0.0.1" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    logs = "";
    child.stdout!.on("data", (data) => (logs += data));
    child.stderr!.on("data", (data) => (logs += data));
    child.on("error", (error) => (logs += String(error)));
    child.once("exit", (code, signal) => (logs += `\nServer exit: ${code} ${signal}`));
    baseURL = `http://127.0.0.1:${port}`;
    try {
      await waitForServer(baseURL, child);
    } catch (error) {
      throw new Error(`Production server failed: ${logs}`, { cause: error });
    }
  }, 120_000);

  afterAll(async () => {
    await nitro?.close();
    if (child && child.exitCode === null && child.signalCode === null) {
      child.kill();
      await new Promise((resolve) => child.once("exit", resolve));
    }
    await upstream?.close(true);
    process.off("unhandledRejection", onUnhandled);
    process.off("uncaughtExceptionMonitor", onException);
    delete process.env.TEST_WS_PROXY_TARGET;
    delete process.env.TEST_WS_HTTP_PROXY_TARGET;
    if (errors.length) {
      console.error(logs, errors);
    }
    expect(errors).toEqual([]);
  });

  it("proxies wildcard targets, encoded paths, queries and bidirectional messages", async () => {
    for (const pathname of ["/external/hello/world", "/external/a%2Fb/hello%20world/%25"]) {
      const socket = await connect("/external/../" + pathname.slice(1) + "?hello=world%2Fq&echo=1");
      const welcome = JSON.parse(await nextMessage(socket));
      expect(welcome).toMatchObject({
        url: expect.stringContaining(pathname.slice("/external".length)),
        authorization: "Bearer test",
        cookie: "session=test",
        extra: "value",
        forwarded: "forwarded",
      });
      expect(new URL(welcome.url).search).toBe("?hello=world%2Fq&echo=1");
      expect(welcome.connection).not.toBe("keep-alive, Upgrade");
      socket.send("client hello");
      expect(await nextMessage(socket)).toBe("upstream:client hello");
      socket.send("second message");
      expect(await nextMessage(socket)).toBe("upstream:second message");
      socket.close(1000);
      await onceClosed(socket);
    }
  });

  it("does not send an ordinary upstream request while resolving an env-expanded HTTP proxy target", async () => {
    const requestsBefore = upstreamRequests;
    const socket = await connect("/external-http/hello?hello=world");
    expect(JSON.parse(await nextMessage(socket))).toMatchObject({
      authorization: "Bearer test",
      url: expect.stringMatching(/\/hello\?hello=world$/),
    });
    socket.send("http target");
    expect(await nextMessage(socket)).toBe("upstream:http target");
    expect(upstreamRequests).toBe(requestsBefore);
    socket.close(1000);
    await onceClosed(socket);
  });

  it("supports relative targets through the existing WebSocket route", async () => {
    const socket = await connect("/internal/chat?hello=world");
    expect(JSON.parse(await nextMessage(socket))).toMatchObject({
      url: expect.stringMatching(/^http:\/\/[^/]+\/internal\/chat\?hello=world$/),
      upgrade: "websocket",
      forwarded: "forwarded",
    });
    socket.send("hello");
    expect(await nextMessage(socket)).toBe("direct:hello");
    socket.close(1000);
    await onceClosed(socket);
  });

  it("applies forwarding and filtering to relative targets", async () => {
    const socket = await connect("/internal-filtered/chat");
    const welcome = JSON.parse(await nextMessage(socket));
    expect(welcome).toMatchObject({
      acceptEncoding: null,
      clientSecret: null,
      authorization: null,
      cookie: null,
      extra: "value",
      forwarded: "forwarded",
      upgradeRequest: {
        url: expect.stringMatching(/^http:\/\/[^/]+\/internal-filtered\/chat$/),
        headers: { "x-proxy-extra": "forwarded", "x-proxy-test": "value" },
      },
    });
    for (const name of ["authorization", "cookie", "accept-encoding", "x-client-secret"]) {
      expect(welcome.upgradeRequest.headers[name]).toBeUndefined();
    }
    expect(welcome.upgradeRequest.headers.cookie).toBeUndefined();
    expect(welcome.upgradeRequest.headers["accept-encoding"]).toBeUndefined();
    socket.close(1000);
    await onceClosed(socket);
  });

  it("applies request header filters to the upstream connection", async () => {
    const socket = await connect("/filtered/chat");
    const welcome = JSON.parse(await nextMessage(socket));
    expect(welcome.authorization).toBeNull();
    expect(welcome.cookie).toBeNull();
    socket.close(1000);
    await onceClosed(socket);
  });

  it("rejects invalid, missing and expanded malformed targets with a sanitized response", async () => {
    for (const endpoint of ["/invalid/test", "/port/test", "/missing/test", "/malformed/test"]) {
      const response = await upgradeResponse(endpoint, baseURL);
      const expectedStatus = endpoint.startsWith("/malformed/") ? 503 : 400;
      expect(response).toMatch(
        new RegExp(`^HTTP/1\\.1 ${expectedStatus} WebSocket proxy is unavailable`)
      );
      expect(response).not.toMatch(/Invalid URL|TypeError|ftp:\/\/|\$TEST_MISSING_WS_TARGET/);
    }
  });

  async function connect(path: string): Promise<WebSocket> {
    const socket = new WebSocket(new URL(path, baseURL), {
      headers: {
        authorization: "Bearer test",
        cookie: "session=test",
        "accept-encoding": "gzip",
        "x-client-secret": "do-not-forward",
        "x-proxy-test": "value",
      },
    } as any);
    await new Promise<void>((resolve, reject) => {
      socket.addEventListener("open", () => resolve(), { once: true });
      socket.addEventListener(
        "error",
        (event) => {
          console.error("Production logs:", logs);
          reject(
            (event as Event & { error?: Error }).error || new Error("WebSocket upgrade failed")
          );
        },
        { once: true }
      );
    });
    return socket;
  }
});

function nextMessage(socket: WebSocket): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    socket.addEventListener("message", (event) => resolve(String(event.data)), { once: true });
    socket.addEventListener("error", () => reject(new Error("WebSocket receive failed")), {
      once: true,
    });
    socket.addEventListener("close", () => reject(new Error("WebSocket closed before message")), {
      once: true,
    });
  });
}

function onceClosed(socket: WebSocket): Promise<void> {
  return new Promise((resolve) =>
    socket.addEventListener("close", () => resolve(), { once: true })
  );
}

async function reservePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const port = (server.address() as { port: number }).port;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

async function upgradeResponse(path: string, baseURL: string): Promise<string> {
  const { connect } = await import("node:net");
  const url = new URL(path, baseURL);
  return new Promise<string>((resolve, reject) => {
    const socket = connect(Number(url.port), url.hostname);
    socket.setEncoding("utf-8");
    socket.once("error", reject);
    socket.once("connect", () =>
      socket.write(
        `GET ${url.pathname} HTTP/1.1\r\nHost: localhost\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n`
      )
    );
    let response = "";
    socket.on("data", (data) => {
      response += data;
      if (data.includes("\r\n\r\n")) {
        socket.end();
        resolve(response);
      }
    });
  });
}
