import type { Nitro } from "nitro/types";
import type { Server } from "srvx";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createServer } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { serve } from "crossws/server/node";
import { build, createNitro, loadOptions } from "nitro/builder";
import { waitForServer } from "./_wait-for-server.ts";

describe.skipIf(process.env.NITRO_BUILDER === "vite")(
  "node WebSocket proxy literal HTTP targets",
  () => {
    let nitro: Nitro | undefined;
    let httpUpstream: Upstream;
    let httpsUpstream: Upstream;
    let child: ReturnType<typeof spawn>;
    let serverURL: string;
    let baseURL: string;
    let logs = "";
    const errors: unknown[] = [];
    const onUnhandled = (error: unknown) => errors.push(error);
    const onException = (error: unknown) => errors.push(error);
    const certPath = join(import.meta.dirname, "fixtures/websocket-http-proxy-cert.pem");
    const keyPath = join(import.meta.dirname, "fixtures/websocket-http-proxy-key.pem");

    beforeAll(async () => {
      process.on("unhandledRejection", onUnhandled);
      process.on("uncaughtExceptionMonitor", onException);
      httpUpstream = await startUpstream();
      httpsUpstream = await startUpstream({
        cert: readFileSync(certPath, "utf8"),
        key: readFileSync(keyPath, "utf8"),
      });
      process.env.TEST_WS_HTTP_PROXY_TARGET_PLACEHOLDER = `${httpUpstream.origin}/echo/**`;
      const rootDir = join(import.meta.dirname, "fixtures/websocket-http-proxy");
      nitro = await createNitro(
        await loadOptions(
          {
            preset: "node-server",
            compatibilityDate: "2026-01-01",
            rootDir,
            serverEntry: join(import.meta.dirname, "fixtures/websocket-http-proxy.ts"),
            handlers: [
              {
                route: "/direct-region/**",
                ws: true,
                handler: join(import.meta.dirname, "fixtures/websocket-http-proxy-direct.ts"),
              },
              {
                route: "/**",
                middleware: true,
                handler: join(import.meta.dirname, "fixtures/websocket-http-proxy-middleware.ts"),
              },
            ],
            features: { websocket: true },
            routeRules: {
              "/literal-http/**": {
                proxy: {
                  to: `${httpUpstream.origin}/echo/**`,
                  headers: { "x-proxy-extra": "forwarded" },
                },
              },
              "/literal-https/**": {
                proxy: {
                  to: `${httpsUpstream.origin}/echo/**`,
                  headers: { "x-proxy-extra": "forwarded" },
                },
              },
              "/literal-filtered/**": {
                proxy: {
                  to: `${httpsUpstream.origin}/echo/**`,
                  forwardHeaders: ["x-proxy-test"],
                  filterHeaders: ["authorization", "cookie", "x-client-secret"],
                  headers: { "x-proxy-extra": "forwarded" },
                },
              },
              "/placeholder-http/**": {
                proxy: {
                  to: "{{TEST_WS_HTTP_PROXY_TARGET_PLACEHOLDER}}",
                  headers: { "x-proxy-extra": "forwarded" },
                },
              },
              "/protected-literal/**": {
                proxy: { to: `${httpUpstream.origin}/echo/**` },
              },
              "/direct-region/**": {
                headers: { "x-direct-rule": "applied" },
                proxy: { to: `${httpUpstream.origin}/echo/**` },
              },
              "/invalid-literal/**": { proxy: { to: "ftp://example.com/ws" } },
              "/missing-literal/**": { proxy: { to: "" } },
            },
          },
          {
            c12: {
              configFile: "websocket-http-proxy-disabled.config",
              rcFile: "websocket-http-proxy-disabled.rc",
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
        env: {
          ...process.env,
          NODE_EXTRA_CA_CERTS: certPath,
          NITRO_PORT: String(port),
          NITRO_HOST: "127.0.0.1",
        },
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
      await httpUpstream?.server.close(true);
      await httpsUpstream?.server.close(true);
      process.off("unhandledRejection", onUnhandled);
      process.off("uncaughtExceptionMonitor", onException);
      delete process.env.TEST_WS_HTTP_PROXY_TARGET_PLACEHOLDER;
      if (errors.length) {
        console.error(logs, errors);
      }
      expect(errors).toEqual([]);
    });

    it("proxies literal HTTP targets over WebSocket without an ordinary upstream request", async () => {
      const before = httpUpstream.ordinary;
      const socket = await connect("/literal-http/hello/world?echo=1");
      const welcome = JSON.parse(await nextMessage(socket));
      expect(welcome).toMatchObject({
        authorization: "Bearer test",
        cookie: "session=test",
        extra: "value",
        forwarded: "forwarded",
      });
      const url = new URL(welcome.url);
      expect(url.pathname).toBe("/echo/hello/world");
      expect(url.search).toBe("?echo=1");
      socket.send("client hello");
      expect(await nextMessage(socket)).toBe("upstream:client hello");
      socket.send("second message");
      expect(await nextMessage(socket)).toBe("upstream:second message");
      socket.close(1000);
      await onceClosed(socket);
      expect(httpUpstream.ordinary).toBe(before);

      const response = await fetch(`${baseURL}/literal-http/plain?q=1`);
      expect(response.status).toBe(200);
      expect(await response.text()).toBe("ordinary:/echo/plain?q=1");
      expect(httpUpstream.ordinary).toBe(before + 1);

      const nextSocket = await connect("/literal-http/second");
      expect(JSON.parse(await nextMessage(nextSocket))).toMatchObject({
        url: expect.stringMatching(/\/echo\/second$/),
      });
      nextSocket.close(1000);
      await onceClosed(nextSocket);
      expect(httpUpstream.ordinary).toBe(before + 1);
    });

    it("proxies literal HTTPS targets over WebSocket without an ordinary upstream request", async () => {
      const before = httpsUpstream.ordinary;
      const socket = await connect("/literal-https/secure?token=1");
      const welcome = JSON.parse(await nextMessage(socket));
      const url = new URL(welcome.url);
      expect(url.pathname).toBe("/echo/secure");
      expect(url.search).toBe("?token=1");
      expect(welcome).toMatchObject({
        authorization: "Bearer test",
        extra: "value",
        forwarded: "forwarded",
      });
      socket.send("secure hello");
      expect(await nextMessage(socket)).toBe("upstream:secure hello");
      socket.send("secure again");
      expect(await nextMessage(socket)).toBe("upstream:secure again");
      socket.close(1000);
      await onceClosed(socket);
      expect(httpsUpstream.ordinary).toBe(before);

      const response = await fetch(`${baseURL}/literal-https/plain`);
      expect(response.status).toBe(200);
      expect(await response.text()).toBe("ordinary:/echo/plain");
      expect(httpsUpstream.ordinary).toBe(before + 1);

      const nextSocket = await connect("/literal-https/second");
      expect(JSON.parse(await nextMessage(nextSocket))).toMatchObject({
        url: expect.stringMatching(/\/echo\/second$/),
      });
      nextSocket.close(1000);
      await onceClosed(nextSocket);
      expect(httpsUpstream.ordinary).toBe(before + 1);
    });

    it("expands an explicitly configured env placeholder target for WebSocket upgrades", async () => {
      const before = httpUpstream.ordinary;
      const socket = await connect("/placeholder-http/hello");
      const welcome = JSON.parse(await nextMessage(socket));
      expect(welcome).toMatchObject({
        authorization: "Bearer test",
        forwarded: "forwarded",
      });
      expect(new URL(welcome.url).pathname).toBe("/echo/hello");
      socket.send("placeholder");
      expect(await nextMessage(socket)).toBe("upstream:placeholder");
      socket.close(1000);
      await onceClosed(socket);
      expect(httpUpstream.ordinary).toBe(before);
    });

    it("prefers a direct WebSocket handler in a matching proxy region while ordinary HTTP proxies", async () => {
      const before = httpUpstream.ordinary;
      const socket = await connect("/direct-region/hello");
      const welcome = JSON.parse(await nextMessage(socket));
      expect(welcome).toMatchObject({
        direct: true,
        authorization: "Bearer test",
        forwarded: null,
      });
      expect(new URL(welcome.url).pathname).toBe("/direct-region/hello");
      socket.send("direct");
      expect(await nextMessage(socket)).toBe("direct:direct");
      socket.close(1000);
      await onceClosed(socket);
      expect(httpUpstream.ordinary).toBe(before);

      const response = await fetch(`${baseURL}/direct-region/plain`);
      expect(response.status).toBe(200);
      expect(response.headers.get("x-direct-rule")).toBe("applied");
      expect(await response.text()).toBe("ordinary:/echo/plain");
      expect(httpUpstream.ordinary).toBe(before + 1);
    });

    it("applies header forwarding and filtering to literal proxy targets", async () => {
      const before = httpsUpstream.ordinary;
      const socket = await connect("/literal-filtered/chat");
      const welcome = JSON.parse(await nextMessage(socket));
      expect(welcome).toMatchObject({
        authorization: null,
        cookie: null,
        secret: null,
        acceptEncoding: null,
        extra: "value",
        forwarded: "forwarded",
      });
      expect(new URL(welcome.url).pathname).toBe("/echo/chat");
      socket.send("filtered");
      expect(await nextMessage(socket)).toBe("upstream:filtered");
      socket.close(1000);
      await onceClosed(socket);
      expect(httpsUpstream.ordinary).toBe(before);
    });

    it("keeps middleware authorization effective while resolving WebSocket hooks", async () => {
      const before = httpUpstream.ordinary;
      const denied = await upgradeResponse("/protected-literal/denied", baseURL);
      expect(denied).toMatch(/^HTTP\/1\.1 401 /);
      expect(denied).toContain("Unauthorized");
      expect(httpUpstream.ordinary).toBe(before);

      const socket = await connect("/protected-literal/allowed", {
        "x-access-token": "allow",
      });
      const welcome = JSON.parse(await nextMessage(socket));
      expect(new URL(welcome.url).pathname).toBe("/echo/allowed");
      socket.send("allowed");
      expect(await nextMessage(socket)).toBe("upstream:allowed");
      socket.close(1000);
      await onceClosed(socket);
      expect(httpUpstream.ordinary).toBe(before);
    });

    it("rejects invalid literal targets with a sanitized response", async () => {
      const before = httpUpstream.ordinary;
      for (const endpoint of ["/invalid-literal/test", "/missing-literal/test"]) {
        const response = await upgradeResponse(endpoint, baseURL);
        expect(response).toMatch(/^HTTP\/1\.1 400 WebSocket proxy is unavailable/);
        expect(response).not.toMatch(/Invalid URL|TypeError|ftp:\/\//);
      }
      expect(httpUpstream.ordinary).toBe(before);
    });

    async function connect(path: string, headers: Record<string, string> = {}): Promise<WebSocket> {
      const socket = new WebSocket(new URL(path, baseURL), {
        headers: {
          authorization: "Bearer test",
          cookie: "session=test",
          "accept-encoding": "gzip",
          "x-client-secret": "do-not-forward",
          "x-proxy-test": "value",
          ...headers,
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
  }
);

interface Upstream {
  server: Server;
  origin: string;
  ordinary: number;
}

async function startUpstream(tls?: {
  cert: string;
  key: string;
}): Promise<{ server: Server; origin: string; ordinary: number }> {
  const state = { ordinary: 0 };
  const server = serve({
    fetch(request) {
      state.ordinary++;
      const url = new URL(request.url);
      return new Response(`ordinary:${url.pathname}${url.search}`);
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
                secret: request.headers.get("x-client-secret"),
                acceptEncoding: request.headers.get("accept-encoding"),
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
    ...(tls ? { tls } : {}),
  });
  await server.ready();
  return {
    server,
    origin: new URL(server.url!).origin,
    get ordinary() {
      return state.ordinary;
    },
  };
}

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
    const finish = () => resolve(response);
    socket.on("data", (data) => {
      response += data;
    });
    socket.once("end", finish);
    socket.once("close", finish);
  });
}
