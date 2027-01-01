import { defineHandler, handleCacheHeaders, toResponse, withCacheIsolation } from "h3";
import type { EventHandler, H3Event } from "h3";
import { FastResponse } from "srvx";
import { defineCachedFunction as _defineCachedFunction } from "ocache";
import type { CachedEventHandlerOptions, CachedFunction, StorageInterface } from "ocache";
import {
  cacheFunctionDefaults,
  cacheHandlerDefaults,
  cacheInvalidationOptions,
  createCacheStorage,
} from "#nitro/virtual/cache";
import { useNitroApp } from "./app.ts";
import { defineTrackedCachedHandler } from "./cache-paths.ts";
import type { CachedFunctionOptions, CachedHandlerOptions } from "nitro/types";

let _cacheStorage: StorageInterface | undefined;

export function cacheStorage(): StorageInterface {
  return (_cacheStorage ??= createCacheStorage());
}

export function defaultOnError(error: unknown): void {
  console.error("[cache]", error);
  useNitroApp().captureError?.(error as Error, { tags: ["cache"] });
}

export function defineCachedFunction<T, ArgsT extends unknown[] = any[]>(
  fn: (...args: ArgsT) => T | Promise<T>,
  opts: CachedFunctionOptions<T, ArgsT> = {}
): CachedFunction<T, ArgsT> {
  return _defineCachedFunction(fn, {
    storage: cacheStorage,
    group: "nitro/functions",
    onError: defaultOnError,
    ...cacheFunctionDefaults,
    ...definedOptions(opts),
  });
}

export function defineCachedHandler(
  handler: EventHandler,
  opts: CachedHandlerOptions = {}
): EventHandler {
  const resolvedOptions: CachedEventHandlerOptions<any> = {
    storage: cacheStorage,
    group: "nitro/handlers",
    onError: defaultOnError,
    toResponse: (value, event) => toResponse(value, event as H3Event),
    createResponse: (body, init) => new FastResponse(body as BodyInit, init),
    handleCacheHeaders: (event, conditions) => handleCacheHeaders(event as H3Event, conditions),
    ...cacheHandlerDefaults,
    ...definedOptions(opts),
  };
  const ocacheHandler = withCacheIsolation(
    defineTrackedCachedHandler(
      handler as any,
      resolvedOptions,
      resolvedOptions.storage === cacheStorage && cacheInvalidationOptions
    ) as EventHandler
  );
  return defineHandler((event) => ocacheHandler(event as any));
}

function definedOptions<T extends object>(opts: T): T {
  const defined = {} as T;
  for (const key in opts) {
    if (opts[key] !== undefined) {
      defined[key] = opts[key];
    }
  }
  return defined;
}
