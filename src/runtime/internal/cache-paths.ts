import { defineCachedHandler as _defineCachedHandler } from "ocache";
import type { CachedEventHandlerOptions, HTTPEvent, StorageInterface } from "ocache";
import { H3Event } from "h3";
import type { InvalidateCacheOptions, InvalidateCacheResult } from "nitro/types";

const DEFAULT_MAX_ENTRIES = 1000;

type CacheHandler = {
  resolveKeys: (event: HTTPEvent) => Promise<string[]>;
  invalidate: (event: HTTPEvent) => Promise<void>;
};
type RegisteredRequest = {
  event: HTTPEvent;
  path: string;
  resource: string;
  origin: string;
  identity: string;
};
type RegisteredCache = {
  handler?: CacheHandler;
  storage: () => StorageInterface;
  allowQuery: boolean | readonly string[] | undefined;
  customGetKey: boolean;
  baseCount: number;
  requests: RegisteredRequest[];
  maxEntries: number;
  varies?: readonly string[];
};

const registeredCaches = new Set<RegisteredCache>();
const observedRequests = new Map<RegisteredRequest, RegisteredCache>();

export function defineTrackedCachedHandler<E extends HTTPEvent>(
  handler: Parameters<typeof _defineCachedHandler<E>>[0],
  cachedOpts: CachedEventHandlerOptions<E>,
  trackPaths?: boolean | { maxEntries?: number }
): ReturnType<typeof _defineCachedHandler<E>> {
  const managedCacheKeys = new WeakMap<HTTPEvent, string>();
  const maxEntries =
    (typeof trackPaths === "object" && trackPaths?.maxEntries) || DEFAULT_MAX_ENTRIES;
  const registration: RegisteredCache | undefined =
    trackPaths && trackedStorage(cachedOpts.storage)
      ? {
          storage: () =>
            typeof cachedOpts.storage === "function" ? cachedOpts.storage!() : cachedOpts.storage!,
          allowQuery: cachedOpts.allowQuery,
          customGetKey: cachedOpts.getKey !== undefined,
          baseCount: Array.isArray(cachedOpts.base) ? cachedOpts.base.length : 1,
          requests: [],
          maxEntries,
          varies: cachedOpts.varies,
        }
      : undefined;
  const trackedOpts: CachedEventHandlerOptions<E> = {
    ...cachedOpts,
    getKey: async (event) => {
      const managedKey = managedCacheKeys.get(event);
      if (managedKey !== undefined) {
        return managedKey;
      }
      const key = await cachedOpts.getKey?.(event);
      if (registration && registration.handler) {
        await rememberRequest(registration, managedCacheKeys, event, key || "");
      }
      return key || "";
    },
  };
  const cachedHandler = _defineCachedHandler(handler, trackedOpts);
  if (registration) {
    registration.handler = cachedHandler as unknown as CacheHandler;
  }
  return cachedHandler;
}

/** Invalidate observed responses for a concrete request path in the current worker. */
export async function invalidateCache(
  path: string,
  opts: InvalidateCacheOptions = {}
): Promise<InvalidateCacheResult> {
  const url = new URL(path, "http://localhost");
  if (url.pathname.includes("*")) {
    throw new TypeError("Cache invalidation requires a concrete path, not a wildcard pattern.");
  }
  const method = opts.method?.toUpperCase() || "*";
  if (method !== "*" && method !== "GET" && method !== "HEAD") {
    throw new TypeError("Cache invalidation supports only GET and HEAD cache entries.");
  }
  const keys = new Set<string>();
  for (const registration of [...registeredCaches]) {
    const storage = registration.storage();
    const target = requestTarget(url, registration.allowQuery, registration.customGetKey);
    for (const request of [...registration.requests]) {
      if (request.path !== url.pathname) continue;
      if (method !== "*" && request.event.req.method !== method) continue;
      if (url.search && request.resource !== target.resource) continue;
      const resolvedKeys = await registration.handler!.resolveKeys(request.event);
      if (method === "*") {
        for (const key of resolvedKeys) {
          if ((await storage.get(key)) != null) keys.add(key);
        }
        await registration.handler!.invalidate(request.event);
        forgetRequest(registration, request);
      } else {
        for (const key of resolvedKeys.slice(0, registration.baseCount)) {
          const entry = await storage.get(key);
          if (entry != null) {
            keys.add(key);
            await storage.set(key, null);
          }
        }
      }
    }
  }
  return { keys: [...keys], count: keys.size };
}

async function rememberRequest(
  registration: RegisteredCache,
  managedCacheKeys: WeakMap<HTTPEvent, string>,
  event: HTTPEvent,
  key: string
): Promise<void> {
  if (
    (event.req.method !== "GET" && event.req.method !== "HEAD") ||
    event.req.headers.has("range")
  ) {
    return;
  }
  const url = new URL(event.url || event.req.url);
  const requestHeaders = new Headers();
  for (const name of registration.varies || []) {
    const value = event.req.headers.get(name);
    if (value !== null) requestHeaders.set(name, value);
  }
  const snapshot = new H3Event(
    new Request(url, { method: event.req.method, headers: requestHeaders })
  ) as unknown as HTTPEvent;
  managedCacheKeys.set(snapshot, key);
  const resolvedKeys = await registration.handler!.resolveKeys(snapshot);
  const request: RegisteredRequest = {
    event: snapshot,
    path: url.pathname,
    resource: requestTarget(url, registration.allowQuery, registration.customGetKey).resource,
    origin: url.origin,
    identity: JSON.stringify([...resolvedKeys].sort()),
  };
  const existing = registration.requests.find(
    (entry) =>
      entry.identity === request.identity &&
      entry.event.req.method === event.req.method &&
      entry.origin === request.origin
  );
  const record = existing || request;
  record.event = request.event;
  registration.requests.push(record);
  observedRequests.delete(record);
  observedRequests.set(record, registration);
  registeredCaches.add(registration);
  const limit = registration.maxEntries;
  while (observedRequests.size > limit) {
    const oldest = observedRequests.keys().next().value as RegisteredRequest;
    if (oldest === record) break;
    forgetRequest(observedRequests.get(oldest)!, oldest);
  }
}

function forgetRequest(registration: RegisteredCache, request: RegisteredRequest) {
  const index = registration.requests.indexOf(request);
  if (index !== -1) registration.requests.splice(index, 1);
  observedRequests.delete(request);
  if (registration.requests.length === 0) registeredCaches.delete(registration);
}

function trackedStorage(storage: CachedEventHandlerOptions["storage"]): boolean {
  return storage !== undefined;
}

function requestTarget(
  url: URL,
  allowQuery: boolean | readonly string[] | undefined,
  customGetKey = false
): { resource: string } {
  if (customGetKey || allowQuery === true) return { resource: url.pathname + url.search };
  if (!allowQuery) return { resource: url.pathname };
  const query = new URLSearchParams();
  if (Array.isArray(allowQuery)) {
    for (const name of new Set(allowQuery)) {
      for (const value of url.searchParams.getAll(name).sort()) query.append(name, value);
    }
  }
  const search = query.toString();
  return { resource: url.pathname + (search ? `?${search}` : "") };
}

/** @internal Exposes only counts; no request keys or headers are exported for diagnostics. */
export function getCacheInvalidationStats(): { handlers: number; requests: number } {
  return { handlers: registeredCaches.size, requests: observedRequests.size };
}

export const revalidate: typeof invalidateCache = invalidateCache;
