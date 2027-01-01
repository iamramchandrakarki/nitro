import { expect, it } from "vitest";
import type { Nitro } from "nitro/types";
import { initNitroRouting } from "../../src/routing.ts";

it("filters missing handlers before checking their route target", () => {
  const nitro = {
    options: {
      _routeTarget: "edge",
      dev: false,
      preset: "vercel",
      baseURL: "/",
      experimental: {
        routeTargets: { edge: { runtime: "edge", routes: ["/api/edge"] } },
      },
      routeRules: {},
      routes: {},
      handlers: [null, { route: "/api/edge", handler: "./edge.ts" }],
      serveStatic: false,
      publicAssets: [],
    },
    scannedHandlers: [undefined, { route: "/api/node", handler: "./node.ts" }],
    logger: { warn() {} },
  } as unknown as Nitro;
  initNitroRouting(nitro);

  expect(() => nitro.routing.sync()).not.toThrow();
  expect(nitro.routing.routes.match("GET", "/api/edge")).toMatchObject({
    handler: "./edge.ts",
  });
  expect(nitro.routing.routes.match("GET", "/api/node")).toBeUndefined();
});

it("uses the shared router to preserve route syntax and global fallbacks", () => {
  const nitro = {
    options: {
      _routeTarget: "edge",
      dev: false,
      preset: "vercel",
      baseURL: "/",
      experimental: {
        routeTargets: {
          edge: { runtime: "edge", routes: ["/api/edge", "/resource/:id", "/articles/**"] },
        },
      },
      routeRules: {},
      routes: {},
      handlers: [
        { route: "/api/edge", handler: "./literal.ts" },
        { route: "/resource/:id", handler: "./param.ts" },
        { route: "/articles/:slug/**", handler: "./catch-all.ts" },
        { route: "/api/node", handler: "./node.ts" },
        { route: "/**", handler: "./fallback.ts" },
        { route: "/api/edge", middleware: true, handler: "./middleware.ts" },
        { route: "/api/node", middleware: true, handler: "./node-middleware.ts" },
      ],
      serveStatic: false,
      publicAssets: [],
    },
    scannedHandlers: [],
    logger: { warn() {} },
  } as unknown as Nitro;
  initNitroRouting(nitro);
  nitro.routing.sync();

  expect(nitro.routing.routes.match("GET", "/api/edge")).toMatchObject({
    handler: "./literal.ts",
  });
  expect(nitro.routing.routes.match("GET", "/resource/42")).toMatchObject({
    handler: "./param.ts",
  });
  expect(nitro.routing.routes.match("GET", "/articles/a/b")).toMatchObject({
    handler: "./catch-all.ts",
  });
  expect(nitro.routing.routes.match("GET", "/api/node")).toMatchObject({
    handler: "./fallback.ts",
  });
  expect(nitro.routing.routedMiddleware.matchAll("GET", "/api/edge").map((h) => h.handler)).toEqual(
    ["./middleware.ts"]
  );
});
