import { H3Event } from "h3";
import type { EventHandler } from "h3";
import { defineCachedFunction } from "ocache";
import type { CacheEntry, StorageInterface } from "ocache";
import { afterEach, describe, expect, it, vi } from "vitest";
import { defineCachedHandler } from "../../src/runtime/cache.ts";
import { createCacheStorageCache } from "../../src/runtime/internal/cache-storage.ts";

const virtualCache = vi.hoisted(() => ({ storage: undefined as StorageInterface | undefined }));

vi.mock("#nitro/virtual/cache", () => ({
  cacheFunctionDefaults: {},
  cacheHandlerDefaults: {},
  createCacheStorage: () => virtualCache.storage!,
}));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("CacheStorage cache driver", () => {
  it("uses the global CacheStorage only when explicitly created", async () => {
    const fake = createFakeCacheStorage();
    vi.stubGlobal("caches", fake.storage);

    const backend = createCacheStorageCache();
    await backend.set("key", { value: "global", mtime: 1 });

    expect(await backend.get("key")).toMatchObject({ value: "global" });
    expect(fake.storage.open).toHaveBeenCalledOnce();
    expect(fake.storage.open).toHaveBeenCalledWith("nitro");

    vi.stubGlobal("caches", undefined);
    expect(() => createCacheStorageCache()).toThrow(
      /cache\.driver: "cache-storage".*global `caches`.*Cloudflare Workers.*"memory"/s
    );
  });

  it("round trips, overwrites and deletes binary ocache entries", async () => {
    const fake = createFakeCacheStorage();
    const backend = createCacheStorageCache({ storage: fake.storage });
    expect(backend.binary).toBe(true);
    expect(backend.maxEntryBytes).toBeUndefined();
    await expect(backend.get("missing")).resolves.toBeNull();

    const bytes = new Uint8Array([0, 255, 65]);
    const entry: CacheEntry<Uint8Array> = { value: bytes, payload: "value", mtime: 1 };
    await backend.set("binary", entry);
    const restored = await backend.get<CacheEntry<Uint8Array>>("binary");
    expect(restored?.value).toBeInstanceOf(Uint8Array);
    expect(restored?.value).toEqual(bytes);

    await backend.set("binary", { ...entry, value: new Uint8Array([66]) });
    expect((await backend.get<CacheEntry<Uint8Array>>("binary"))?.value).toEqual(
      new Uint8Array([66])
    );
    await backend.set("binary", null);
    await expect(backend.get("binary")).resolves.toBeNull();
  });

  it("isolates named caches and encodes the key prefix and key as one URL segment", async () => {
    const fake = createFakeCacheStorage();
    const first = createCacheStorageCache({
      storage: fake.storage,
      name: "first",
      baseUrl: "https://example.com/cache-root",
      keyPrefix: "tenant:",
    });
    const second = createCacheStorageCache({ storage: fake.storage, name: "second" });
    const key = "cache:handlers/a b?x=1#hash/%";

    await first.set(key, { value: "first", mtime: 1 });
    await second.set(key, { value: "second", mtime: 1 });

    expect(await first.get(key)).toMatchObject({ value: "first" });
    expect(await second.get(key)).toMatchObject({ value: "second" });
    const request = fake.requests.find((request) =>
      request.url.startsWith("https://example.com/")
    )!;
    expect(request.method).toBe("GET");
    expect(request.url).toBe(
      "https://example.com/cache-root/tenant%3Acache%3Ahandlers%2Fa%20b%3Fx%3D1%23hash%2F%25"
    );
    expect([...request.headers]).toEqual([]);
  });

  it("forwards finite storage TTLs to the platform response", async () => {
    const fake = createFakeCacheStorage();
    const backend = createCacheStorageCache({ storage: fake.storage });

    await backend.set("short", { value: "entry", mtime: 1 }, { ttl: 1.2 });
    await backend.set("indefinite", { value: "entry", mtime: 1 });

    expect(fake.response("nitro", "short")?.headers.get("cache-control")).toBe("public, max-age=2");
    expect(fake.response("nitro", "indefinite")?.headers.get("cache-control")).toBeNull();
  });

  it("shares one cache opening across concurrent operations", async () => {
    const fake = createFakeCacheStorage();
    const backend = createCacheStorageCache({ storage: fake.storage });

    await Promise.all([
      backend.set("one", { value: 1, mtime: 1 }),
      backend.set("two", { value: 2, mtime: 1 }),
      backend.get("missing"),
    ]);

    expect(fake.storage.open).toHaveBeenCalledOnce();
    expect(fake.storage.open).toHaveBeenCalledWith("nitro");
    expect(await backend.get("one")).toMatchObject({ value: 1 });
    expect(await backend.get("two")).toMatchObject({ value: 2 });
  });

  it("keeps ocache invalidation fencing for concurrent resolutions", async () => {
    const fake = createFakeCacheStorage();
    const storage = createCacheStorageCache({ storage: fake.storage });
    let resolveStale!: (value: string) => void;
    let calls = 0;
    const cached = defineCachedFunction(
      (key: string) =>
        ++calls === 1
          ? new Promise<string>((resolve) => {
              resolveStale = resolve;
            })
          : Promise.resolve("fresh"),
      { name: "concurrent", maxAge: 60, storage, getKey: (key: string) => key }
    );

    const stale = cached("key");
    await vi.waitFor(() => expect(calls).toBe(1));
    await cached.invalidate("key");
    resolveStale("stale");
    await expect(stale).resolves.toBe("stale");
    await expect(cached("key")).resolves.toBe("fresh");
    expect(calls).toBe(2);
  });

  it("preserves ocache resolver timeout errors", async () => {
    vi.useFakeTimers();
    const fake = createFakeCacheStorage();
    const cached = defineCachedFunction((_key: string) => new Promise(() => {}), {
      name: "timeout",
      maxAge: 60,
      maxResolveTime: 0.001,
      getKey: (key: string) => key,
      storage: createCacheStorageCache({ storage: fake.storage }),
    });

    const result = cached("key");
    const assertion = expect(result).rejects.toMatchObject({ name: "TimeoutError" });
    await vi.advanceTimersByTimeAsync(1);
    await assertion;
  });
});

describe("cached responses with CacheStorage", () => {
  it("restores binary responses and honors their ETag without forwarding request credentials", async () => {
    const fake = createFakeCacheStorage();
    virtualCache.storage = createCacheStorageCache({ storage: fake.storage, name: "responses" });
    let calls = 0;
    const body = new Uint8Array([0, 255, 65]);
    const handler = defineCachedHandler(
      () => {
        calls++;
        return new Response(calls === 1 ? body : new Uint8Array([66]), {
          headers: { etag: '"response-v1"', "x-origin-call": String(calls) },
        });
      },
      { name: "response", maxAge: 60 }
    );

    const first = await request(handler);
    expect([...new Uint8Array(await first.arrayBuffer())]).toEqual([...body]);
    await vi.waitFor(() => expect(fake.size("responses")).toBe(1));

    const second = await request(handler, {
      authorization: "Bearer secret",
      cookie: "session=secret",
    });
    expect(second.status).toBe(200);
    expect(second.headers.get("etag")).toBe('"response-v1"');
    expect(second.headers.get("x-origin-call")).toBe("1");
    expect([...new Uint8Array(await second.arrayBuffer())]).toEqual([...body]);

    const notModified = await request(handler, { "if-none-match": '"response-v1"' });
    expect(notModified.status).toBe(304);
    expect(notModified.headers.get("etag")).toBe('"response-v1"');
    expect(await notModified.text()).toBe("");
    expect(calls).toBe(1);
    for (const cacheRequest of fake.requests) {
      expect(cacheRequest.headers.get("authorization")).toBeNull();
      expect(cacheRequest.headers.get("cookie")).toBeNull();
      expect(cacheRequest.headers.get("if-none-match")).toBeNull();
    }
  });
});

function createFakeCacheStorage() {
  interface Entry {
    response: Response;
    expires?: number;
  }
  const caches = new Map<string, Map<string, Entry>>();
  const requests: Request[] = [];
  const keys = new WeakMap<Request, string>();
  const cacheKey = (request: Request) => {
    const key = request.url.slice(request.url.indexOf("/", 8) + 1);
    keys.set(request, key);
    return key;
  };
  const storage = {
    open: vi.fn(async (name: string) => {
      let entries = caches.get(name);
      if (!entries) {
        entries = new Map();
        caches.set(name, entries);
      }
      return {
        async match(request: Request) {
          requests.push(request);
          const key = cacheKey(request);
          const entry = entries.get(key);
          if (entry?.expires !== undefined && Date.now() >= entry.expires) {
            entries.delete(key);
            return undefined;
          }
          return entry?.response.clone();
        },
        async put(request: Request, response: Response) {
          requests.push(request);
          const maxAge = response.headers.get("cache-control")?.match(/max-age=(\d+)/)?.[1];
          entries.set(cacheKey(request), {
            response: response.clone(),
            expires: maxAge ? Date.now() + Number(maxAge) * 1000 : undefined,
          });
        },
        async delete(request: Request) {
          requests.push(request);
          return entries.delete(cacheKey(request));
        },
      };
    }),
  } as unknown as CacheStorage & { open: ReturnType<typeof vi.fn> };

  return {
    storage,
    requests,
    size(name: string) {
      return caches.get(name)?.size || 0;
    },
    response(name: string, key: string) {
      const request = requests.find(
        (request) => request.url.startsWith("https://nitro.cache/") && keys.get(request) === key
      );
      return request ? caches.get(name)?.get(keys.get(request)!)?.response : undefined;
    },
  };
}

async function request(handler: EventHandler, headers?: HeadersInit): Promise<Response> {
  return (await handler(
    new H3Event(new Request("https://example.com/api/cache-storage", { headers }))
  )) as Response;
}
