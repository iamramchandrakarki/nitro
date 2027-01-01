/** Ocache adapter for h3/rules/cache, which does not expose its management handle. */
import type { EventHandler, H3Event, HTTPEvent } from "h3";
import type { CacheRuleOptions } from "h3/rules";
import {
  defineHandler,
  handleCacheHeaders,
  HTTPError,
  HTTPResponse,
  toResponse,
  withCacheIsolation,
} from "h3";
import type { CachedEventHandlerOptions } from "ocache";
import { FastResponse } from "srvx";
import { cacheStorage, defaultOnError } from "./cache.ts";
import { cacheInvalidationOptions } from "#nitro/virtual/cache";
import { defineTrackedCachedHandler } from "./cache-paths.ts";

const VOLATILE_CORS_HEADERS = ["access-control-allow-origin", "access-control-allow-credentials"];
const CREDENTIAL_HEADERS = ["authorization", "proxy-authorization"];

export function defineRouteRuleCachedHandler(
  handler: EventHandler,
  cachedOpts: CacheRuleOptions
): EventHandler {
  const allowCredentials = cachedOpts.allowAuthorization === true;
  const strip = allowCredentials ? [] : CREDENTIAL_HEADERS;
  const restore = variableHeaderNames(cachedOpts, allowCredentials).filter(
    (name) => !strip.includes(name)
  );
  const cachedHandler = defineTrackedCachedHandler(
    (cachedOpts.headersOnly ? handler : withRequestHeaderFilter(handler, strip, restore)) as any,
    {
      toResponse: async (value, event) => {
        const res = moveVolatileHeaders(
          await toResponse(value, event as H3Event),
          event as H3Event
        );
        const cacheControl = res.headers.get("cache-control");
        if (cacheControl) servedCacheControl.set(event, cacheControl);
        return res;
      },
      handleCacheHeaders: (event, conditions) =>
        withPreservedCacheControl(
          event as H3Event,
          conditions,
          cachedOpts.sendCacheControl !== false
        ),
      createResponse: (body, init) => new FastResponse(body as BodyInit, init),
      storage: cacheStorage,
      onError: defaultOnError,
      ...cachedOpts,
      ...(allowCredentials && { varies: [...(cachedOpts.varies ?? []), ...CREDENTIAL_HEADERS] }),
    } as CachedEventHandlerOptions<any>,
    cacheInvalidationOptions
  );
  const isolatedHandler = withCacheIsolation(cachedHandler as EventHandler);
  return defineHandler(async (event) => {
    if (restore.length > 0) {
      savedHeaders.set(
        event,
        restore.map((name) => event.req.headers.get(name))
      );
    }
    const res = await isolatedHandler(event);
    if (res instanceof Response && res.status === 304) {
      return new HTTPResponse(null, { status: 304, headers: res.headers });
    }
    return res;
  });
}

function moveVolatileHeaders(res: Response, event: H3Event): Response {
  if (event.req.method !== "GET" && event.req.method !== "HEAD") return res;
  const moved: [string, string][] = [];
  for (const name of VOLATILE_CORS_HEADERS) {
    const value = res.headers.get(name);
    if (value !== null) moved.push([name, value]);
  }
  const getSetCookie = (res.headers as Headers & { getSetCookie?: () => string[] }).getSetCookie;
  const cookies = getSetCookie
    ? getSetCookie.call(res.headers)
    : getSetCookiesFallback(res.headers);
  const vary = event.context.routeRules?.cors ? res.headers.get("vary") : null;
  const varyNames =
    vary === null
      ? []
      : vary
          .split(",")
          .map((name) => name.trim())
          .filter(Boolean);
  const varyRest = varyNames.filter((name) => name.toLowerCase() !== "origin");
  const dropVaryOrigin = varyRest.length < varyNames.length;
  if (moved.length === 0 && cookies.length === 0 && !dropVaryOrigin) return res;
  const strip = (headers: Headers) => {
    for (const [name] of moved) headers.delete(name);
    if (cookies.length > 0) headers.delete("set-cookie");
    if (dropVaryOrigin) {
      if (varyRest.length > 0) headers.set("vary", varyRest.join(", "));
      else headers.delete("vary");
    }
  };
  try {
    strip(res.headers);
  } catch {
    res = new Response(res.body, res);
    strip(res.headers);
  }
  for (const [name, value] of moved) event.res.headers.set(name, value);
  for (const cookie of cookies) event.res.headers.append("set-cookie", cookie);
  return res;
}

function getSetCookiesFallback(headers: Headers): string[] {
  const value = headers.get("set-cookie");
  return value === null ? [] : [value];
}

function setRequestHeaders(event: H3Event, names: string[], values: (string | null)[]) {
  const apply = (headers: Headers) => {
    for (let i = 0; i < names.length; i++) {
      const value = values[i];
      if (value == null) headers.delete(names[i]);
      else headers.set(names[i], value);
    }
  };
  const applied = (headers: Headers) =>
    names.every((name, i) => headers.get(name) === (values[i] ?? null));
  try {
    if (applied(event.req.headers)) return true;
    apply(event.req.headers);
    if (applied(event.req.headers)) return true;
  } catch {}
  try {
    const original = event.req;
    const headers = new Headers(original.headers);
    apply(headers);
    (event as { -readonly [K in keyof H3Event]: H3Event[K] }).req = new Request(original.url, {
      method: original.method,
      headers,
    }) as typeof original;
    event.req.context = original.context;
    if (original.runtime) event.req.runtime = original.runtime;
  } catch {
    return false;
  }
  return applied(event.req.headers);
}

const savedHeaders = new WeakMap<H3Event, (string | null)[]>();
const servedCacheControl = new WeakMap<HTTPEvent, string>();

function withPreservedCacheControl(
  event: H3Event,
  conditions: Parameters<typeof handleCacheHeaders>[1],
  sendCacheControl: boolean
) {
  const existing = servedCacheControl.get(event) ?? event.res.headers.get("cache-control");
  const preserve = !sendCacheControl || (existing !== null && isPrivateCacheControl(existing));
  const matched = handleCacheHeaders(event, conditions);
  if (preserve) {
    if (existing) event.res.headers.set("cache-control", existing);
    else event.res.headers.delete("cache-control");
  }
  return matched;
}

function isPrivateCacheControl(value: string) {
  const unquoted = value.replace(/\\./gs, "").replace(/"[^"]*"?/g, "");
  return /(?:^|,)\s*(?:private|no-store)\s*(?:[=,]|$)/i.test(unquoted);
}

function withRequestHeaderFilter(
  handler: EventHandler,
  strip: string[],
  restore: string[]
): EventHandler {
  const names = [...strip, ...restore];
  const stripped = strip.map(() => null);
  return (event) => {
    if (names.length > 0 && (event.req.method === "GET" || event.req.method === "HEAD")) {
      const saved = savedHeaders.get(event);
      const values = saved ? [...stripped, ...saved] : [...stripped, ...restore.map(() => null)];
      if (!setRequestHeaders(event, names, values)) {
        for (const name of strip) {
          if (event.req.headers.get(name) !== null) {
            throw new HTTPError({
              status: 500,
              message:
                "Cache rule could not strip the credential headers from the request before a cached dispatch.",
            });
          }
        }
      }
    }
    return handler(event);
  };
}

function variableHeaderNames(opts: CacheRuleOptions, allowCredentials: boolean) {
  const allowsCookies = (opts.allowCookies ?? []).some((name) => name?.trim());
  const varies = allowCredentials
    ? [...(opts.varies ?? []), ...CREDENTIAL_HEADERS]
    : (opts.varies ?? []);
  return [...new Set(varies.filter(Boolean).map((name) => name.toLowerCase()))].filter(
    (name) => !(allowsCookies && name === "cookie")
  );
}
