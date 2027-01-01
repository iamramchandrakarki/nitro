import { HTTPError } from "h3";
import type { DeepReadonly } from "nitro/types";
import type { ProxyRuleOptions } from "h3/rules";
import { joinURL, withoutBase } from "ufo";
import {
  getURLPathname,
  isRequestPathInScope,
  isTargetPathInScope,
  decodePathForScope,
} from "./ws-proxy-path.ts";

export interface WebSocketProxyRule {
  options: DeepReadonly<Partial<ProxyRuleOptions>>;
}

export interface WebSocketProxyRequest {
  url: string;
  path: string;
  search: string;
}

export type ResolvedWebSocketProxyTarget =
  | { type: "internal"; href: string }
  | { type: "external"; href: string; headers?: HeadersInit };

export function resolveWebSocketProxyTarget(
  request: WebSocketProxyRequest,
  rule: WebSocketProxyRule
): ResolvedWebSocketProxyTarget {
  const target = rule.options.to?.trim();
  if (!target) throw invalidTarget();
  const base = rule.options.base;
  let resolved: string;
  if (target.endsWith("/**")) {
    const prefix = target.slice(0, -3);
    resolved = joinURL(prefix, resolveTail(request, base) + request.search);
    assertTargetInScope(resolved, targetBasePath(prefix));
  } else {
    const template = base === undefined ? undefined : parseSplatTemplate(target);
    if (template) {
      const prefix = template.literals[0]!;
      resolved = interpolateSplat(template, resolveTail(request, base).slice(1));
      assertTargetInScope(resolved, targetBasePath(prefix));
      assertTargetOrigin(resolved, prefix, request.url);
      resolved = appendSearch(resolved, request.search);
    } else {
      resolved = appendSearch(target, request.search);
    }
  }
  return validateTarget(resolved, rule.options.headers as HeadersInit | undefined);
}

function resolveTail(request: WebSocketProxyRequest, base?: string): string {
  const rawPath = request.path;
  let scopeBase = base;
  if (base && /[:*()\\]/.test(base)) {
    const count = patternSegmentCount(base);
    if (!count) throw invalidTarget();
    scopeBase = leadingSegments(rawPath, count);
    if (scopeBase === undefined) throw invalidTarget();
  }
  if (!scopeBase) return rawPath.replace(/^(?:[/\\]|%(?:25)*(?:2f|5c))+/i, "/");
  if (
    !(rawPath === scopeBase || rawPath.startsWith(scopeBase + "/")) ||
    !isRequestPathInScope(rawPath, scopeBase)
  ) {
    const decoded = decodePathForScope(rawPath);
    const derived =
      decoded === rawPath || !isRequestPathInScope(decoded, decodePathForScope(scopeBase))
        ? undefined
        : leadingSegments(rawPath, countSegments(scopeBase));
    if (derived === undefined) throw invalidTarget();
    scopeBase = derived;
  }
  return withoutBase(rawPath, scopeBase);
}

function parseSplatTemplate(target: string) {
  let index = target.indexOf("**");
  const authority =
    /^(?:[a-z][a-z\d+.-]*:[/\\]*|[/\\]{2,})[^/\\?#]*/i.exec(target)?.[0].length ?? 0;
  if (index === -1 || index <= authority) return;
  const marker = target.search(/[?#]/);
  const valueStart = marker === -1 ? Number.POSITIVE_INFINITY : marker;
  const literals: string[] = [];
  const encoders: ((tail: string) => string)[] = [];
  let last = 0;
  for (; index !== -1; index = target.indexOf("**", last)) {
    literals.push(target.slice(last, index));
    encoders.push(
      index > valueStart
        ? (tail) =>
            tail.replace(/[#&+;=?]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)
        : (tail) => tail
    );
    last = index + 2;
  }
  literals.push(target.slice(last));
  return { literals, encoders };
}

function interpolateSplat(
  template: NonNullable<ReturnType<typeof parseSplatTemplate>>,
  tail: string
): string {
  let resolved = template.literals[0]!;
  for (let index = 0; index < template.encoders.length; index++) {
    resolved += template.encoders[index]!(tail) + template.literals[index + 1];
  }
  return resolved;
}

function targetBasePath(prefix: string): string {
  const path = getURLPathname(prefix);
  return path.endsWith("/") ? path.slice(0, -1) : path;
}

function assertTargetInScope(resolved: string, base: string): void {
  if (!isTargetPathInScope(getURLPathname(resolved), base)) throw invalidTarget();
}

function assertTargetOrigin(resolved: string, prefix: string, url: string): void {
  try {
    const expected = new URL(prefix, url);
    const actual = new URL(resolved, url);
    if (expected.origin !== actual.origin || expected.protocol !== actual.protocol)
      throw invalidTarget();
  } catch {
    throw invalidTarget();
  }
}

function validateTarget(target: string, headers?: HeadersInit): ResolvedWebSocketProxyTarget {
  const internal = target.startsWith("/") && !target.startsWith("//");
  const converted = target.replace(/^https?:/i, (scheme) =>
    scheme.toLowerCase() === "http:" ? "ws:" : "wss:"
  );
  let url: URL;
  try {
    url = new URL(converted, internal ? "ws://proxy.local" : undefined);
  } catch {
    throw invalidTarget();
  }
  if (
    (url.protocol !== "ws:" && url.protocol !== "wss:") ||
    url.hash ||
    (internal && url.origin !== "ws://proxy.local")
  ) {
    throw invalidTarget();
  }
  return internal
    ? { type: "internal", href: converted }
    : { type: "external", href: converted, headers };
}

function appendSearch(target: string, search: string): string {
  if (!search) return target;
  const end = target.indexOf("#");
  const href = end === -1 ? target : target.slice(0, end);
  const hash = end === -1 ? "" : target.slice(end);
  const separator = /[?&]$/.test(href) ? "" : href.includes("?") ? "&" : "?";
  return href + separator + search.slice(1) + hash;
}

function patternSegmentCount(base: string): number | undefined {
  const segments = base.replace(/^\//, "").split("/");
  let depth = 0;
  for (const segment of segments) {
    if (/^\*\*|^:.*[?*+]$/.test(segment)) return;
    for (const char of segment) {
      if (char === "{") depth++;
      else if (char === "}") depth--;
    }
    if (depth !== 0) return;
  }
  return segments.length;
}

function countSegments(base: string): number {
  return base.replace(/^\//, "").split("/").length;
}

function leadingSegments(pathname: string, count: number): string | undefined {
  let index = 0;
  for (let i = 0; i < count; i++) {
    index = pathname.indexOf("/", index + 1);
    if (index === -1) return i === count - 1 ? pathname : undefined;
  }
  return pathname.slice(0, index);
}

function invalidTarget(): HTTPError {
  return new HTTPError({ status: 400, statusText: "Invalid WebSocket proxy target" });
}
