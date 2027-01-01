import type { HTTPEvent } from "h3";
import type {
  CacheOptions as OCacheOptions,
  CachedEventHandlerOptions as OCacheEventHandlerOptions,
  HTTPEvent as OCacheHTTPEvent,
} from "ocache";

export type { CacheEntry, CachedFunction, ResponseCacheEntry } from "ocache";

/**
 * Options for `defineCachedFunction`.
 *
 * @see https://nitro.build/docs/cache
 */
export type CachedFunctionOptions<T = any, ArgsT extends unknown[] = any[]> = OCacheOptions<
  T,
  ArgsT
>;

/** @deprecated Use {@link CachedFunctionOptions}. */
export type CacheOptions<T = any, ArgsT extends unknown[] = any[]> = CachedFunctionOptions<
  T,
  ArgsT
>;

/**
 * Options for `defineCachedHandler`.
 *
 * @see https://nitro.build/docs/cache
 */
export interface CachedHandlerOptions extends Omit<
  OCacheEventHandlerOptions<HTTPEvent & OCacheHTTPEvent>,
  "toResponse" | "createResponse" | "handleCacheHeaders"
> {}

export interface InvalidateCacheOptions {
  /** Invalidate only this HTTP method. Defaults to both GET and HEAD variants. */
  method?: "GET" | "HEAD" | "get" | "head";
}

export interface InvalidateCacheResult {
  /** Number of entries which existed and were removed. */
  count: number;
  /** Storage keys resolved and removed, in cache registration order. */
  keys: string[];
}

/** @deprecated Use {@link CachedHandlerOptions}. */
export type CachedEventHandlerOptions = CachedHandlerOptions;
