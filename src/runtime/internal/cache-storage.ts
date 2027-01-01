import { createBlobStorage } from "ocache";
import type { StorageInterface } from "ocache";

interface CacheStorageCacheOptions {
  name?: string;
  baseUrl?: string;
  keyPrefix?: string;
  storage?: CacheStorage;
}

/** Cache storage backed by the runtime's global CacheStorage implementation. */
export function createCacheStorageCache(opts: CacheStorageCacheOptions = {}): StorageInterface {
  const storage = opts.storage ?? globalThis.caches;
  if (!storage || typeof storage.open !== "function") {
    throw new Error(
      '`cache.driver: "cache-storage"` requires a global `caches` (CacheStorage) implementation. Use a runtime that provides CacheStorage, such as Cloudflare Workers, or configure `cache.driver: "memory"` or `"kv"`.'
    );
  }

  const name = opts.name || "nitro";
  const baseUrl = normalizeBaseUrl(opts.baseUrl);
  const keyPrefix = encodeURIComponent(opts.keyPrefix ?? "");
  let cachePromise: Promise<Cache> | undefined;
  const getCache = () => (cachePromise ??= storage.open(name));

  return createBlobStorage({
    async get(key) {
      const cache = await getCache();
      const response = await cache.match(cacheRequest(baseUrl, keyPrefix, key));
      return response ? response.arrayBuffer() : null;
    },
    async set(key, value, setOpts) {
      const cache = await getCache();
      const request = cacheRequest(baseUrl, keyPrefix, key);
      if (value === null) {
        await cache.delete(request);
        return;
      }
      const headers = new Headers();
      if (setOpts?.ttl && Number.isFinite(setOpts.ttl)) {
        headers.set("cache-control", `public, max-age=${Math.ceil(setOpts.ttl)}`);
      }
      await cache.put(request, new Response(value as BodyInit, { headers }));
    },
  });
}

function normalizeBaseUrl(value?: string): URL {
  const url = new URL(value ?? "https://nitro.cache/");
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("`cache.cacheStorage.baseUrl` must be an absolute HTTP(S) URL.");
  }
  url.search = "";
  url.hash = "";
  if (!url.pathname.endsWith("/")) {
    url.pathname += "/";
  }
  return url;
}

function cacheRequest(baseUrl: URL, keyPrefix: string, key: string): Request {
  const url = new URL(baseUrl);
  url.pathname += `${keyPrefix}${encodeURIComponent(key)}`;
  return new Request(url);
}
