import { H3Core } from "h3";
import { describe, expect, it, vi } from "vitest";
import type { Nitro, NitroApp } from "nitro/types";
import appTemplate from "../../src/build/virtual/app.ts";
import { loadOptions } from "../../src/config/loader.ts";
import { initAsyncPlugins } from "../../src/runtime/internal/async-plugins.ts";
import { initHealthCheck } from "../../src/runtime/internal/health-check.ts";
import { HookableCore } from "../../src/runtime/internal/hookable.ts";

describe("runtime: health checks", () => {
  it("answers probes during boot without releasing ordinary requests before ordered plugins finish", async () => {
    const app = createRenderedApp();
    const pending = createDeferred();
    const order: string[] = [];
    initAsyncPlugins(app, pending.promise, [
      () => {
        order.push("first");
      },
      async () => {
        await Promise.resolve();
        order.push("second");
      },
    ]);
    const ready = app.ready!;

    await expectHealth(app, "/healthz/startup", 503, {
      status: "INITIALIZING",
      checks: { "nitro:init": { status: "PENDING" } },
    });
    await expectHealth(app, "/healthz/readiness", 503, {
      status: "INITIALIZING",
      checks: { "nitro:init": { status: "PENDING" } },
    });
    await expectHealth(app, "/healthz/liveness", 200, { status: "UP" });

    let ordinarySettled = false;
    const ordinaryRequest = Promise.resolve(app.fetch(new Request("http://localhost/"))).then(
      (response) => {
        ordinarySettled = true;
        return response;
      }
    );
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(ordinarySettled).toBe(false);
    expect(order).toEqual([]);

    pending.resolve();
    await ready;
    expect(order).toEqual(["first", "second"]);
    await expectHealth(app, "/healthz/startup", 200, {
      status: "UP",
      checks: { "nitro:init": { status: "UP" } },
    });
    await expectHealth(app, "/healthz/readiness", 200, {
      status: "UP",
      checks: { "nitro:init": { status: "UP" } },
    });
    await ordinaryRequest;
    expect(ordinarySettled).toBe(true);
  });

  it("reports rejected initialization without exposing its error", async () => {
    const app = createApp();
    const ready = Promise.reject(new Error("database secret"));
    await ready.catch(() => {});
    app.ready = ready;

    const response = await app.fetch(new Request("http://localhost/healthz/startup"));
    expect(response.status).toBe(503);
    const text = await response.text();
    expect(JSON.parse(text)).toEqual({
      status: "DOWN",
      checks: {
        "nitro:init": { status: "DOWN", errorCode: "INITIALIZATION_FAILED" },
      },
    });
    expect(text).not.toContain("database secret");
  });

  it("runs registered startup and readiness checks after initialization", async () => {
    const app = createApp();
    let cacheReady = false;
    app.registerStartupCheck("cache-warmup", () => {
      if (!cacheReady) {
        throw new Error("warming");
      }
    });
    app.registerReadinessCheck("database", async () => {});

    await expectHealth(app, "/healthz/startup", 503, {
      status: "DOWN",
      checks: {
        "nitro:init": { status: "UP" },
        "cache-warmup": { status: "DOWN", errorCode: "CHECK_FAILED" },
      },
    });

    cacheReady = true;
    await expectHealth(app, "/healthz/readiness", 200, {
      status: "UP",
      checks: {
        "nitro:init": { status: "UP" },
        "cache-warmup": { status: "UP" },
        database: { status: "UP" },
      },
    });
  });

  it("runs checks registered during async plugin initialization", async () => {
    const app = createApp();
    initAsyncPlugins(
      app,
      Promise.resolve().then(() => app.registerReadinessCheck("database", () => {})),
      []
    );
    await app.ready;
    await expectHealth(app, "/healthz/readiness", 200, {
      status: "UP",
      checks: { "nitro:init": { status: "UP" }, database: { status: "UP" } },
    });
  });

  it("propagates invalid async plugin registrations and reports initialization down", async () => {
    const app = createApp();
    const unhandled = await trackUnhandledRejections(async () => {
      initAsyncPlugins(app, Promise.resolve(), [
        (app) => {
          app.registerReadinessCheck("invalid name", () => {});
        },
      ]);
      await expect(app.ready).rejects.toThrow("Health check names");
      await expectHealth(app, "/healthz/readiness", 503, {
        status: "DOWN",
        checks: {
          "nitro:init": { status: "DOWN", errorCode: "INITIALIZATION_FAILED" },
        },
      });
    });
    expect(unhandled).toHaveLength(1);
    expect(unhandled[0]).toBeInstanceOf(Error);
    expect((unhandled[0] as Error).message).toContain("Health check names");
  });

  it("returns bounded stable dependency failures without secrets or raw addresses", async () => {
    const app = createApp();
    const secret = "postgres://admin:secret@10.20.30.40:5432/private";
    app.registerReadinessCheck("database", () => {
      throw new Error(secret);
    });
    app.registerReadinessCheck("cache", () => ({ address: "10.20.30.40", password: "secret" }));

    const response = await app.fetch(new Request("http://localhost/healthz/readiness"));
    expect(response.status).toBe(503);
    const text = await response.text();
    expect(JSON.parse(text)).toEqual({
      status: "DOWN",
      checks: {
        "nitro:init": { status: "UP" },
        database: { status: "DOWN", errorCode: "CHECK_FAILED" },
        cache: { status: "UP" },
      },
    });
    expect(text).not.toContain(secret);
    expect(text).not.toContain("10.20.30.40");
    await expectHealth(app, "/healthz/liveness", 200, { status: "UP" });
  });

  it("marks readiness down on shutdown without running dependency checks", async () => {
    const app = createApp();
    let calls = 0;
    app.registerReadinessCheck("database", () => {
      calls++;
    });

    await app.hooks!.callHook("shutdown", {
      waitUntil: () => {},
      signal: new AbortController().signal,
    });

    await expectShutdown(app);
    await expectHealth(app, "/healthz/liveness", 200, { status: "UP" });
    expect(calls).toBe(0);
  });

  it.each(["shutdown", "close"] as const)(
    "keeps readiness down when %s starts during a dependency check",
    async (hook) => {
      const app = createApp();
      const pending = createDeferred();
      app.registerReadinessCheck("database", () => pending.promise);
      const response = Promise.resolve(
        app.fetch(new Request("http://localhost/healthz/readiness"))
      );
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      if (hook === "shutdown") {
        await app.hooks!.callHook(hook, {
          waitUntil: () => {},
          signal: new AbortController().signal,
        });
      } else {
        await app.hooks!.callHook(hook);
      }
      pending.resolve();
      expect((await response).status).toBe(503);
      await expectShutdown(app);
    }
  );

  it("joins the configured path with the app base URL and leaves other routes and methods alone", async () => {
    const app = createRenderedApp("/_status/", "/api/");
    app.h3!["~middleware"].push((event) => {
      event.res.status = 405;
      return "app";
    });
    app.h3!["~dispatch"] = app.h3!["~composed"] = undefined;

    await expectHealth(app, "/api/_status/liveness", 200, { status: "UP" });
    for (const method of ["GET", "POST", "OPTIONS"]) {
      const response = await app.fetch(
        new Request("http://localhost/healthz/liveness", { method })
      );
      expect(await response.text()).toBe("app");
    }
  });

  it("resolves health checks as explicitly enabled and disabled by default", async () => {
    const rootDir = new URL("../../", import.meta.url).pathname;
    expect((await loadOptions({ rootDir }, { dotenv: false })).healthCheck).toMatchObject({
      enabled: false,
      path: "/healthz",
    });
    expect(
      (
        await loadOptions(
          { rootDir, healthCheck: { enabled: true, path: "/_status/" } },
          { dotenv: false }
        )
      ).healthCheck
    ).toMatchObject({ enabled: true, path: "/_status/" });
  });

  it("keeps registration inert and probes unregistered when disabled", async () => {
    const app = createRenderedApp("/healthz", "/", false);
    const check = vi.fn();
    app.registerReadinessCheck("database", check);
    app.h3!["~middleware"].push(() => "app");
    app.h3!["~dispatch"] = app.h3!["~composed"] = undefined;
    const response = await app.fetch(new Request("http://localhost/healthz/readiness"));
    expect(await response.text()).toBe("app");
    expect(check).not.toHaveBeenCalled();
  });

  it("accepts repeated identical registration without duplicating checks", async () => {
    const app = createApp();
    const check = vi.fn();
    app.registerReadinessCheck("database", check);
    app.registerReadinessCheck("database", check);
    await expectHealth(app, "/healthz/readiness", 200, {
      status: "UP",
      checks: { "nitro:init": { status: "UP" }, database: { status: "UP" } },
    });
    expect(check).toHaveBeenCalledTimes(1);
  });

  it("isolates registrations and probe state per app instance", async () => {
    const first = createApp();
    const second = createApp();
    first.registerReadinessCheck("database", () => {
      throw new Error("down");
    });
    second.registerReadinessCheck("database", () => {});
    expect((await first.fetch(new Request("http://localhost/healthz/readiness"))).status).toBe(503);
    expect((await second.fetch(new Request("http://localhost/healthz/readiness"))).status).toBe(
      200
    );
  });

  it("rejects unsafe, reserved, conflicting, and unbounded check registrations", () => {
    const app = createApp();
    expect(() => app.registerReadinessCheck("bad name", () => {})).toThrow();
    expect(() => app.registerReadinessCheck(`x${"x".repeat(64)}`, () => {})).toThrow();
    expect(() => app.registerReadinessCheck("nitro:init", () => {})).toThrow();
    expect(() => app.registerReadinessCheck("nitro:custom", () => {})).toThrow();
    expect(() => app.registerReadinessCheck("not-a-function", "invalid" as never)).toThrow();
    app.registerReadinessCheck("database", () => {});
    expect(() => app.registerStartupCheck("database", () => {})).toThrow();
    for (let index = 1; index < 32; index++) {
      app.registerReadinessCheck(`check-${index}`, () => {});
    }
    expect(() => app.registerReadinessCheck("check-32", () => {})).toThrow();
  });
});

function createApp(path = "/healthz"): NitroApp {
  const h3 = new H3Core();
  const app: NitroApp = {
    h3,
    hooks: new HookableCore(),
    fetch: (req: Request) => h3.fetch(req),
    captureError: () => {},
    registerStartupCheck: () => {},
    registerReadinessCheck: () => {},
  };
  initHealthCheck(app, path);
  return app;
}

function createRenderedApp(path = "/healthz", baseURL = "/", enabled = true): NitroApp {
  const source = appTemplate({
    options: {
      plugins: [],
      experimental: {},
      healthCheck: { enabled, path },
      baseURL,
      features: {},
    },
    routing: {
      routes: { hasRoutes: () => false, routes: [] },
      webSocketRoutes: { hasRoutes: () => false },
      routeRules: { hasRoutes: () => false },
      routedMiddleware: { hasRoutes: () => false },
      globalMiddleware: [],
    },
  } as unknown as Nitro)
    .template()
    .replace(/^import .+;\n/gm, "")
    .replace(/^export /gm, "");
  const load = new Function(
    "H3Core",
    "HookableCore",
    "initHealthCheck",
    "errorHandler",
    `${source}\nreturn createNitroApp();`
  );
  return load(H3Core, HookableCore, initHealthCheck, () => new Response(null, { status: 500 }));
}

async function expectHealth(
  app: NitroApp,
  path: string,
  status: number,
  body: Record<string, unknown>
) {
  const response = await app.fetch(new Request(`http://localhost${path}`));
  expect(response.status).toBe(status);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(response.headers.get("content-type")).toBe("application/json");
  expect(await response.json()).toEqual(body);
}

async function expectShutdown(app: NitroApp) {
  await expectHealth(app, "/healthz/readiness", 503, {
    status: "DOWN",
    checks: {
      "nitro:shutdown": { status: "DOWN", errorCode: "SHUTTING_DOWN" },
    },
  });
}

async function trackUnhandledRejections(fn: () => Promise<void>): Promise<unknown[]> {
  const reasons: unknown[] = [];
  const listeners = process.listeners("unhandledRejection");
  const listener = (reason: unknown) => reasons.push(reason);
  process.removeAllListeners("unhandledRejection");
  process.on("unhandledRejection", listener);
  try {
    await fn();
    await new Promise((resolve) => setTimeout(resolve, 10));
  } finally {
    process.off("unhandledRejection", listener);
    for (const listener of listeners) {
      process.on("unhandledRejection", listener);
    }
  }
  return reasons;
}

function createDeferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((resolvePromise) => (resolve = resolvePromise));
  return { promise, resolve };
}
