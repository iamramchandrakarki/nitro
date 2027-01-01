import { describe, expect, it, vi } from "vitest";
import { H3, HTTPError } from "h3";
import type { EventHandler } from "h3";
import type { CacheRuleOptions } from "h3/rules";
import { routeRules } from "h3/rules";
import { createOcacheRuleHandler } from "h3/rules/cache";
import { createMemoryStorage } from "ocache";
import { FastResponse } from "srvx";

vi.mock("#nitro/virtual/cache", () => ({
  cacheFunctionDefaults: {},
  cacheHandlerDefaults: {},
  cacheInvalidationOptions: false,
  createCacheStorage: createMemoryStorage,
}));

import { cache as nitroCache } from "../../src/runtime/internal/route-rule-handlers.ts";

const snapshot = async (response: Response) => ({
  status: response.status,
  body: await response.text(),
  headers: {
    ...Object.fromEntries(response.headers),
    "set-cookie": response.headers.getSetCookie(),
  } as Record<string, string | string[]>,
});

describe("route-rule cache behavior", () => {
  it("preserves private response behavior", async () => {
    const result = await compare({
      handler: (_event, calls) => {
        const headers = new Headers({
          "cache-control": `private, no-cache, id=${calls()}`,
          "set-cookie": "secret=1",
          "access-control-allow-origin": "https://example.com",
          "access-control-allow-credentials": "true",
          vary: "Origin, Accept",
        });
        return new Response("private", { headers });
      },
      requests: [{ path: "/private" }, { path: "/private" }],
      cors: true,
    });
    expect(result.calls).toBe(2);
    expect(result.responses[0].headers["set-cookie"]).toEqual(["secret=1"]);
    expect(result.responses[1].headers["set-cookie"]).toEqual(["secret=1"]);
  });

  it("strips credentials by default and isolates explicitly public credentials", async () => {
    const handler: EventHandler = (event) =>
      `${event.req.headers.get("authorization")}:${event.req.headers.get("proxy-authorization")}`;
    const requests = [
      { path: "/credentials", headers: { authorization: "Bearer one" } },
      { path: "/credentials", headers: { authorization: "Bearer two" } },
    ];
    const stripped = await compare({ handler, requests });
    expect(stripped.calls).toBe(1);
    expect(stripped.responses.every((response) => response.body === "null:null")).toBe(true);

    const isolated = await compare({
      handler,
      requests: [...requests, requests[0]],
      cache: { allowAuthorization: true },
    });
    expect(isolated.calls).toBe(2);
    expect(isolated.responses.map((response) => response.body)).toEqual([
      "Bearer one:null",
      "Bearer two:null",
      "Bearer one:null",
    ]);
  });

  it("preserves cookie isolation and cache-control settings", async () => {
    const cookies = await compare({
      handler: (event) => event.req.headers.get("cookie") || "anonymous",
      requests: [
        { path: "/cookies", headers: { cookie: "session=one; secret=hidden" } },
        { path: "/cookies", headers: { cookie: "session=two" } },
        { path: "/cookies", headers: { cookie: "session=one; secret=other" } },
      ],
      cache: { allowCookies: ["session"], sendCacheControl: false },
    });
    expect(cookies.calls).toBe(2);
    expect(cookies.responses.map((response) => response.body)).toEqual([
      "session=one",
      "session=two",
      "session=one",
    ]);
    expect(cookies.responses[0].headers["cache-control"]).toBeUndefined();
  });

  it("preserves conditional 304 responses", async () => {
    const result = await compare({
      handler: () =>
        new Response("cached", {
          headers: { etag: '"fixture"', "last-modified": "Wed, 01 Jan 2025 00:00:00 GMT" },
        }),
      requests: [
        { path: "/conditional" },
        { path: "/conditional", headers: { "if-none-match": '"fixture"' } },
        {
          path: "/conditional",
          headers: { "if-modified-since": "Wed, 01 Jan 2025 00:00:00 GMT" },
        },
      ],
    });
    expect(result.calls).toBe(1);
    expect(result.responses.map((response) => response.status)).toEqual([200, 304, 304]);
    expect(result.responses.slice(1).every((response) => response.body === "")).toBe(true);
  });

  it("does not cache errors or non-cacheable statuses", async () => {
    const handler: EventHandler = (event) => {
      if (event.url.searchParams.has("error")) throw new HTTPError({ status: 503 });
      if (event.url.searchParams.has("created")) return new Response("created", { status: 201 });
      return "cached";
    };
    const result = await compare({
      handler,
      requests: [
        { path: "/status" },
        { path: "/status?error" },
        { path: "/status?created" },
        { path: "/status" },
      ],
      cache: { allowQuery: true },
    });
    expect(result.calls).toBe(3);
    expect(result.responses.map((response) => response.status)).toEqual([200, 503, 201, 200]);
    expect(result.responses[3].body).toBe("cached");
  });

  it("bypasses non-GET and range requests without storing them", async () => {
    const result = await compare({
      handler: (_event, calls) => `call ${calls()}`,
      requests: [
        { path: "/bypass", method: "POST" },
        { path: "/bypass", headers: { range: "bytes=0-1" } },
        { path: "/bypass" },
        { path: "/bypass" },
        { path: "/bypass", method: "HEAD" },
      ],
    });
    expect(result.calls).toBe(4);
    expect(result.responses.map((response) => response.body)).toEqual([
      "call 1",
      "call 2",
      "call 3",
      "call 3",
      "",
    ]);
  });
});

async function compare(opts: {
  handler: (event: Parameters<EventHandler>[0], calls: () => number) => unknown;
  requests: { path: string; method?: string; headers?: Record<string, string> }[];
  cache?: Partial<CacheRuleOptions>;
  cors?: boolean;
}) {
  const results = [];
  for (const cache of [createBaselineCache(), nitroCache]) {
    let calls = 0;
    const app = new H3()
      .use(
        routeRules(
          { "/**": { cache: { maxAge: 60, ...opts.cache }, cors: opts.cors } },
          { handlers: { cache } }
        )
      )
      .all("/**", (event) => {
        calls++;
        return opts.handler(event, () => calls);
      });
    const responses = [];
    for (const request of opts.requests) {
      responses.push(await snapshot(await app.request(request.path, request)));
    }
    results.push({ responses, calls });
  }
  expect(results[1]).toEqual(results[0]);
  return results[0];
}

function createBaselineCache() {
  return createOcacheRuleHandler({
    storage: createMemoryStorage,
    defaults: {
      maxAge: 60,
      createResponse: (body, init) => new FastResponse(body as BodyInit, init),
    },
  });
}
