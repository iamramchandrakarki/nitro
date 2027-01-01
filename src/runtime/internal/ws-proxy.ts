import type { ServerRequest } from "srvx";
import type { WebSocketHooks, WebSocketMessage, WebSocketPeer } from "h3";
import { getProxyRequestHeaders, H3Event } from "h3";
import type { ProxyRuleOptions } from "h3/rules";
import { createWebSocketProxy } from "crossws";
import { expandEnv } from "./env-expansion.ts";
import { createSubRequest } from "./sub-request.ts";
import { resolveWebSocketProxyTarget, type WebSocketProxyRule } from "./ws-proxy-target.ts";

export async function resolveWebSocketProxy(
  req: ServerRequest,
  rule: WebSocketProxyRule,
  resolveInternal: (target: string, headers: Headers) => Promise<Partial<WebSocketHooks>>
): Promise<Partial<WebSocketHooks>> {
  const options = expandEnv(rule.options, "WebSocket proxy", {
    warn: import.meta.prerender,
  }) as Partial<ProxyRuleOptions>;
  const url = new URL(req.url);
  const queryIndex = req.url.indexOf("?");
  const path = queryIndex === -1 ? req.url : url.pathname;
  const target = resolveWebSocketProxyTarget(
    { url: req.url, path: path.startsWith("/") ? path : url.pathname, search: url.search },
    { options }
  );
  if (target.type === "internal") {
    const headers = forwardHeaders(req, options, options.headers, true);
    const hooks = await resolveInternal(target.href, headers);
    return forwardPeerRequest(hooks, req, headers);
  }
  const headers = forwardHeaders(req, options, target.headers, false);
  return createWebSocketProxy({ target: target.href, headers: Object.fromEntries(headers) });
}

function forwardHeaders(
  req: ServerRequest,
  options: Partial<ProxyRuleOptions>,
  targetHeaders: HeadersInit | undefined,
  internal: boolean
): Headers {
  const headers = new Headers(
    getProxyRequestHeaders(new H3Event(req), {
      host: internal,
      forwardHeaders: options.forwardHeaders,
      filterHeaders: options.filterHeaders,
    })
  );
  if (internal) {
    headers.set("connection", "upgrade");
    headers.set("upgrade", "websocket");
  } else {
    for (const name of [...headers.keys()]) {
      if (name.startsWith("sec-websocket-")) headers.delete(name);
    }
  }
  for (const [name, value] of new Headers(targetHeaders)) headers.set(name, value);
  return headers;
}

// CrossWS constructs the peer request before resolving route hooks. Keep its
// context and URL, but expose the headers of the in-process target request.
function forwardPeerRequest(
  hooks: Partial<WebSocketHooks>,
  req: ServerRequest,
  headers: Headers
): Partial<WebSocketHooks> {
  const request = createSubRequest(req.url, { headers }, req);
  const peers = new WeakMap<WebSocketPeer, WebSocketPeer>();
  const messages = new WeakMap<WebSocketMessage, WebSocketMessage>();
  const proxyPeer = (peer: WebSocketPeer): WebSocketPeer => {
    let proxy = peers.get(peer);
    if (!proxy) {
      proxy = overrideProperty(peer, "request", request);
      peers.set(peer, proxy);
    }
    return proxy;
  };
  return {
    ...hooks,
    upgrade: hooks.upgrade && (() => hooks.upgrade!(request)),
    open: hooks.open && ((peer) => hooks.open!(proxyPeer(peer))),
    close: hooks.close && ((peer, details) => hooks.close!(proxyPeer(peer), details)),
    error: hooks.error && ((peer, error) => hooks.error!(proxyPeer(peer), error)),
    drain: hooks.drain && ((peer) => hooks.drain!(proxyPeer(peer))),
    ping: hooks.ping && ((peer, data) => hooks.ping!(proxyPeer(peer), data)),
    pong: hooks.pong && ((peer, data) => hooks.pong!(proxyPeer(peer), data)),
    message:
      hooks.message &&
      ((peer, message) => {
        let proxy = messages.get(message);
        if (!proxy) {
          proxy = overrideProperty(message, "peer", proxyPeer(peer));
          messages.set(message, proxy);
        }
        return hooks.message!(proxyPeer(peer), proxy);
      }),
  };
}

function overrideProperty<T extends object, K extends PropertyKey>(
  target: T,
  key: K,
  overrideValue: unknown
): T {
  return new Proxy(target, {
    get(target, property) {
      if (property === key) return overrideValue;
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
    set(target, property, value) {
      return Reflect.set(target, property, value, target);
    },
  });
}
