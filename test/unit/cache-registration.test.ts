import { afterEach, describe, expect, it, vi } from "vitest";
import { H3Event } from "h3";
import type { EventHandler } from "h3";
import { defineCachedHandler, invalidateCache } from "../../src/runtime/cache.ts";
import { getCacheInvalidationStats } from "../../src/runtime/internal/cache-paths.ts";
import { createMemoryStorage } from "ocache";

const options = vi.hoisted(() => ({
  invalidation: false as boolean | { maxEntries?: number },
}));

vi.mock("#nitro/virtual/cache", () => ({
  cacheFunctionDefaults: {},
  cacheHandlerDefaults: {},
  get cacheInvalidationOptions() {
    return options.invalidation;
  },
  createCacheStorage: () => createMemoryStorage(),
}));

async function request(handler: EventHandler, path: string, headers?: HeadersInit) {
  const result = await handler(new H3Event(new Request(`https://example.com${path}`, { headers })));
  return result as Response;
}

afterEach(() => {
  options.invalidation = false;
  vi.restoreAllMocks();
});

describe("opt-in cache invalidation index", () => {
  it("does not register default cached handlers", async () => {
    await request(
      defineCachedHandler(() => "default"),
      "/default-registration"
    );
    await expect(invalidateCache("/default-registration")).resolves.toEqual({ count: 0, keys: [] });
  });

  it("bounds observed requests globally when enabled", async () => {
    options.invalidation = { maxEntries: 2 };
    const handler = defineCachedHandler(() => "bounded");
    await request(handler, "/bounded/one");
    await request(handler, "/bounded/two");
    await request(handler, "/bounded/three");
    expect(getCacheInvalidationStats().requests).toBe(2);
  });

  it("does not copy complete events or serialize credential headers", async () => {
    const baseline = getCacheInvalidationStats().requests;
    options.invalidation = true;
    const assignments = vi.spyOn(Object, "assign");
    const serializations = vi.spyOn(JSON, "stringify");
    let calls = 0;
    const handler = defineCachedHandler(
      (event) => `${event.req.headers.get("authorization")}:${++calls}`,
      { maxAge: 60, getKey: (event) => event.req.headers.get("authorization") || "anonymous" }
    );
    await request(handler, "/credentials", {
      authorization: "Bearer secret-authorization",
      cookie: "session=secret-cookie",
    });
    expect(getCacheInvalidationStats().requests).toBe(baseline + 1);
    expect(assignments.mock.calls.some((args) => args[1] instanceof H3Event)).toBe(false);
    expect(
      serializations.mock.calls.some((args) =>
        JSON.stringify(args).includes("secret-authorization")
      )
    ).toBe(false);
    await expect(invalidateCache("/credentials")).resolves.toMatchObject({ count: 1 });
    await expect(request(handler, "/credentials", { authorization: "again" })).resolves.toEqual(
      expect.objectContaining({ status: 200 })
    );
  });
});
