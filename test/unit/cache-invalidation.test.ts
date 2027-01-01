import { afterAll, describe, expect, it, vi } from "vitest";
import { H3, H3Event } from "h3";
import type { EventHandler } from "h3";
import { routeRules } from "h3/rules";
import type { StorageInterface } from "ocache";
import { defineCachedHandler, invalidateCache, revalidate } from "../../src/runtime/cache.ts";
import { createMemoryStorage } from "ocache";
import { cache as routeRuleCache } from "../../src/runtime/internal/route-rule-handlers.ts";
import { createFSCacheStorage } from "../../src/runtime/internal/cache-fs.ts";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "pathe";
import { tmpdir } from "node:os";

const testCache = vi.hoisted(() => ({ storage: undefined as StorageInterface | undefined }));

vi.mock("#nitro/virtual/cache", async () => {
  const { createMemoryStorage } = await import("ocache");
  return {
    cacheFunctionDefaults: {},
    cacheHandlerDefaults: {},
    cacheInvalidationOptions: true,
    createCacheStorage: () => {
      testCache.storage ??= createMemoryStorage({ maxSize: 0, maxBytes: 0 });
      return testCache.storage;
    },
  };
});

const request = (path: string, init?: RequestInit) =>
  new H3Event(new Request(new URL(path, "https://example.com"), init));

const callHandler = (handler: EventHandler, path: string, init?: RequestInit) =>
  handler(request(path, init)) as unknown as Promise<Response>;

const defineCachedTestHandler = (
  handler: EventHandler<any>,
  opts: Parameters<typeof defineCachedHandler>[1] = {}
) => defineCachedHandler(handler, opts) as EventHandler<any, Promise<Response>>;

const fsDirectories: string[] = [];

async function getTestCacheStorage() {
  const { createCacheStorage } = await import("#nitro/virtual/cache");
  return createCacheStorage();
}
afterAll(async () => {
  await Promise.all(fsDirectories.map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("path cache invalidation", () => {
  it("uses the configured Nitro cache storage", async () => {
    const storage = await getTestCacheStorage();
    expect(storage).toBeDefined();
    await expect(getTestCacheStorage()).resolves.toBe(storage);
  });

  it("exposes the revalidate alias", () => {
    expect(revalidate).toBe(invalidateCache);
  });

  it("invalidates cached handlers, reports keys and re-populates after removal", async () => {
    let calls = 0;
    const handler = defineCachedTestHandler(() => String(++calls), { maxAge: 60 });
    expect(await (await handler(request("/invalidate-handler"))).text()).toBe("1");
    expect(await (await handler(request("/invalidate-handler"))).text()).toBe("1");
    await expect(invalidateCache("/invalidate-handler")).resolves.toMatchObject({ count: 1 });
    expect(await (await handler(request("/invalidate-handler"))).text()).toBe("2");
    await expect(invalidateCache("/missing")).resolves.toEqual({ count: 0, keys: [] });
  });

  it("scopes queries and methods without prefix matches", async () => {
    let calls = 0;
    const handler = defineCachedTestHandler(() => String(++calls), {
      maxAge: 60,
      allowQuery: ["page"],
    });
    const get = (path: string, method = "GET") =>
      handler(request(path, { method })).then((res) => res.text());
    await get("/items?page=1");
    await get("/items?page=2");
    await get("/items-page=1");
    await get("/items?page=1", "HEAD");

    const head = await invalidateCache("/items?page=1", { method: "HEAD" });
    expect(head.count).toBe(1);
    expect(head.keys.every((key) => key.includes(":HEAD:"))).toBe(true);
    expect(await get("/items?page=1")).toBe("1");
    expect(
      (await handler(request("/items?page=1", { method: "HEAD" }))).headers.get("x-cache")
    ).toBe("MISS");
    expect(await get("/items-page=1")).toBe("3");

    const query = await invalidateCache("/items?page=1", { method: "GET" });
    expect(query.count).toBe(1);
    expect(await get("/items?page=1")).toBe("6");
    expect(await get("/items?page=2")).toBe("2");

    await expect(invalidateCache("/items")).resolves.toMatchObject({ count: 3 });
    expect(await get("/items?page=1")).toBe("7");
    expect(await get("/items?page=2")).toBe("8");
  });

  it("does not restore a pending response after invalidation", async () => {
    let calls = 0;
    let releaseResponse!: () => void;
    const responseGate = new Promise<void>((resolve) => {
      releaseResponse = resolve;
    });
    const handler = defineCachedTestHandler(
      async () => {
        calls++;
        if (calls === 1) await responseGate;
        return `call ${calls}`;
      },
      { maxAge: 60 }
    );
    const pending = handler(request("/pending-invalidation"));
    await vi.waitFor(() => expect(calls).toBe(1));

    await expect(invalidateCache("/pending-invalidation")).resolves.toEqual({ count: 0, keys: [] });
    releaseResponse();
    await expect(pending.then((res) => res.text())).resolves.toBe("call 1");
    await expect(handler(request("/pending-invalidation")).then((res) => res.text())).resolves.toBe(
      "call 2"
    );
  });

  it("scopes selected methods without touching an in-flight GET response", async () => {
    let calls = 0;
    let releaseResponse!: () => void;
    const responseGate = new Promise<void>((resolve) => {
      releaseResponse = resolve;
    });
    const handler = defineCachedTestHandler(
      async () => {
        const call = ++calls;
        if (call === 1) await responseGate;
        return `call ${call}`;
      },
      { maxAge: 60 }
    );
    const pending = handler(request("/pending-head-invalidation"));
    await vi.waitFor(() => expect(calls).toBe(1));
    await expect(
      invalidateCache("/pending-head-invalidation", { method: "HEAD" })
    ).resolves.toEqual({ count: 0, keys: [] });
    releaseResponse();
    await expect(pending.then((res) => res.text())).resolves.toBe("call 1");
    await expect(
      handler(request("/pending-head-invalidation")).then((res) => res.text())
    ).resolves.toBe("call 1");
  });

  it("invalidates ignored default query variants by pathname", async () => {
    let calls = 0;
    const handler = defineCachedTestHandler(() => String(++calls), { maxAge: 60 });
    const get = (query = "") =>
      handler(request(`/default-query${query}`)).then((res) => res.text());
    expect(await get("?utm_source=first")).toBe("1");
    expect(await get("?utm_source=second")).toBe("1");
    await expect(invalidateCache("/default-query?ignored=yes")).resolves.toMatchObject({
      count: 1,
    });
    expect(await get()).toBe("2");
    await expect(invalidateCache("/default-query")).resolves.toMatchObject({ count: 1 });
    expect(await get()).toBe("3");
  });

  it("preserves encoded path distinctions and custom keys", async () => {
    let calls = 0;
    const handler = defineCachedTestHandler(() => String(++calls), {
      maxAge: 60,
      getKey: (event) => event.url!.pathname,
    });
    const get = (path: string) => handler(request(path)).then((res) => res.text());
    expect(await get("/café")).toBe("1");
    expect(await get("/caf%C3%A9")).toBe("1");
    expect(await get("/docs%2Fguide")).toBe("2");
    expect(await get("/docs/guide")).toBe("3");
    await expect(invalidateCache("/café")).resolves.toMatchObject({ count: 1 });
    await expect(invalidateCache("/docs%2Fguide")).resolves.toMatchObject({ count: 1 });
    await expect(invalidateCache("/docs/guide")).resolves.toMatchObject({ count: 1 });
    await expect(invalidateCache("/docs")).resolves.toEqual({ count: 0, keys: [] });
    expect(await get("/café")).toBe("4");
  });

  it("normalizes configured query variants without broadening the selection", async () => {
    let calls = 0;
    const handler = defineCachedTestHandler(() => String(++calls), {
      maxAge: 60,
      allowQuery: ["page", "filter"],
    });
    const get = (path: string) => handler(request(path)).then((res) => res.text());
    expect(await get("/query-order?page=1&filter=%2Fa&page=2")).toBe("1");
    expect(await get("/query-order?page=1&filter=%2Fb")).toBe("2");
    await expect(
      invalidateCache("/query-order?filter=%2Fa&page=2&page=1&ignored=yes")
    ).resolves.toMatchObject({ count: 1 });
    expect(await get("/query-order?filter=/a&page=1&page=2")).toBe("3");
    expect(await get("/query-order?page=1&filter=%2Fb")).toBe("2");
  });

  it("preserves raw query distinctions when every query parameter is keyed", async () => {
    let calls = 0;
    const handler = defineCachedTestHandler(() => String(++calls), {
      maxAge: 60,
      allowQuery: true,
    });
    const get = (path: string) => handler(request(path)).then((res) => res.text());
    expect(await get("/raw-query?value=%2Fa")).toBe("1");
    expect(await get("/raw-query?value=/a")).toBe("2");
    expect(await get("/raw-query?value=%2Fa")).toBe("1");
    await expect(invalidateCache("/raw-query?value=%2Fa")).resolves.toMatchObject({ count: 1 });
    expect(await get("/raw-query?value=%2Fa")).toBe("3");
    expect(await get("/raw-query?value=/a")).toBe("2");
  });

  it("treats a literal star in a concrete query as query data", async () => {
    let calls = 0;
    const handler = defineCachedTestHandler(() => String(++calls), {
      maxAge: 60,
      allowQuery: true,
    });
    const get = (path: string) => handler(request(path)).then((res) => res.text());
    expect(await get("/literal-star-query?pattern=*")).toBe("1");
    expect(await get("/literal-star-query?pattern=%2A")).toBe("2");
    await expect(invalidateCache("/literal-star-query?pattern=*")).resolves.toMatchObject({
      count: 1,
    });
    expect(await get("/literal-star-query?pattern=%2A")).toBe("2");
    expect(await get("/literal-star-query?pattern=*")).toBe("3");
  });

  it("retains concrete query variants used by custom cache keys", async () => {
    let calls = 0;
    const handler = defineCachedTestHandler(() => String(++calls), {
      maxAge: 60,
      getKey: (event) => event.url!.pathname + event.url!.search,
    });
    const get = (path: string) => handler(request(path)).then((res) => res.text());
    expect(await get("/custom-query?page=1")).toBe("1");
    expect(await get("/custom-query?page=2")).toBe("2");
    await expect(invalidateCache("/custom-query?page=1")).resolves.toMatchObject({ count: 1 });
    expect(await get("/custom-query?page=2")).toBe("2");
    expect(await get("/custom-query?page=1")).toBe("3");
  });

  it("retains header-specific variants for whole-path invalidation", async () => {
    let calls = 0;
    const handler = defineCachedTestHandler(
      (event) => `${event.req.headers.get("x-tenant")}:${++calls}`,
      { maxAge: 60, varies: ["x-tenant"] }
    );
    const get = (tenant: string) =>
      handler(request("/header-variants", { headers: { "x-tenant": tenant } })).then((res) =>
        res.text()
      );
    expect(await get("one")).toBe("one:1");
    expect(await get("two")).toBe("two:2");
    expect(await get("one")).toBe("one:1");
    await expect(invalidateCache("/header-variants")).resolves.toMatchObject({ count: 2 });
    expect(await get("one")).toBe("one:3");
    expect(await get("two")).toBe("two:4");
  });

  it("keeps origin-specific snapshots for path invalidation", async () => {
    let calls = 0;
    const handler = defineCachedTestHandler(() => String(++calls), { maxAge: 60 });
    const get = (origin: string) =>
      handler(request(`${origin}/origin-specific`)).then((res) => res.text());
    expect(await get("https://one.example.com")).toBe("1");
    expect(await get("https://two.example.com")).toBe("2");
    await expect(invalidateCache("/origin-specific")).resolves.toMatchObject({ count: 2 });
    expect(await get("https://one.example.com")).toBe("3");
    expect(await get("https://two.example.com")).toBe("4");
  });

  it("scopes method selection for custom cache keys", async () => {
    let calls = 0;
    const handler = defineCachedTestHandler(() => String(++calls), {
      maxAge: 60,
      getKey: (event) => event.url!.pathname,
    });
    await handler(request("/method-custom"));
    expect(
      await handler(request("/method-custom", { method: "HEAD" })).then((res) =>
        res.headers.get("x-cache")
      )
    ).toBe("MISS");
    await expect(invalidateCache("/method-custom", { method: "HEAD" })).resolves.toMatchObject({
      count: 1,
    });
    await expect(invalidateCache("/method-custom")).resolves.toMatchObject({ count: 1 });
    expect(
      await handler(request("/method-custom", { method: "HEAD" })).then((res) =>
        res.headers.get("x-cache")
      )
    ).toBe("MISS");
    expect(await handler(request("/method-custom")).then((res) => res.text())).toBe("4");
    expect(
      await handler(request("/method-custom?ignored=yes", { method: "HEAD" })).then((res) =>
        res.headers.get("x-cache")
      )
    ).toBe("HIT");
    expect(await handler(request("/method-custom")).then((res) => res.text())).toBe("4");
  });

  it("invalidates a selected method in every configured base prefix", async () => {
    let calls = 0;
    const handler = defineCachedTestHandler(() => String(++calls), {
      maxAge: 60,
      base: ["/cache-first", "/cache-second"],
    });
    const get = () => handler(request("/multi-base-method")).then((res) => res.text());
    expect(await get()).toBe("1");
    expect(await get()).toBe("1");
    await handler(request("/multi-base-method", { method: "HEAD" }));

    const invalidated = await invalidateCache("/multi-base-method", { method: "GET" });
    expect(invalidated.count).toBe(2);
    expect(invalidated.keys.some((key) => key.startsWith("/cache-first:"))).toBe(true);
    expect(invalidated.keys.some((key) => key.startsWith("/cache-second:"))).toBe(true);
    expect(invalidated.keys.every((key) => !key.includes(":HEAD:"))).toBe(true);
    expect(
      await handler(request("/multi-base-method", { method: "HEAD" })).then((res) =>
        res.headers.get("x-cache")
      )
    ).toBe("HIT");
    expect(await get()).toBe("3");
  });

  it("requires a concrete GET/HEAD target", async () => {
    await expect(invalidateCache("/items/**")).rejects.toThrow("concrete path");
    await expect(invalidateCache("/items", { method: "POST" as any })).rejects.toThrow(
      "GET and HEAD"
    );
  });

  it("does not claim entries belonging to a separate per-handler storage", async () => {
    const storage = createMemoryStorage({ maxSize: 0, maxBytes: 0 });
    const handler = defineCachedTestHandler(() => "cached", { maxAge: 60, storage });
    expect(await handler(request("/custom-storage")).then((res) => res.text())).toBe("cached");
    await expect(invalidateCache("/custom-storage")).resolves.toEqual({ count: 0, keys: [] });
  });

  it("invalidates genuine route-rule cache entries, not all application data", async () => {
    let calls = 0;
    const app = new H3()
      .use(
        routeRules(
          { "/rules/items/**": { cache: { maxAge: 60 } } },
          { handlers: { cache: routeRuleCache } }
        )
      )
      .get("/rules/items/:slug", () => `call ${++calls}`);
    const get = async (path: string) => await (await app.request(path)).text();
    await testCache.storage?.set("session:user", "keep");
    expect(await get("https://example.com/rules/items/one")).toBe("call 1");
    expect(await get("https://example.com/rules/items/two")).toBe("call 2");
    expect(await get("https://example.com/rules/items/one")).toBe("call 1");
    await expect(invalidateCache("/rules/items/one")).resolves.toMatchObject({ count: 1 });
    expect(await get("https://example.com/rules/items/one")).toBe("call 3");
    expect(await get("https://example.com/rules/items/two")).toBe("call 2");
    expect(await testCache.storage?.get("session:user")).toBe("keep");
  });

  it("deletes filesystem-backed values through the ocache deletion contract", async () => {
    const dir = await mkdtemp(join(tmpdir(), "nitro-cache-index-"));
    fsDirectories.push(dir);
    const storage = createFSCacheStorage({ dir });
    await storage.set("nitro:handlers:test", { value: "cached" });
    expect(await storage.get("nitro:handlers:test")).toEqual({ value: "cached" });
    await storage.set("nitro:handlers:test", null);
    expect(await storage.get("nitro:handlers:test")).toBeNull();
  });
});
