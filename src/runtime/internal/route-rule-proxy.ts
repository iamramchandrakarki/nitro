import type { RuleHandler } from "h3/rules";
import { proxy as h3Proxy } from "h3/rules/proxy";
import { isWebsocketProxyResolution } from "./websocket-proxy-marker.ts";

// The built-in `proxy` rule handler imported by the route-rules compiler
// (see `src/build/virtual/routing.ts`), wrapped so WebSocket hook resolution
// never performs an ordinary HTTP proxy request. All other behavior, including
// the rule's `order` and target handling, is delegated to h3 unchanged.
export const proxy: RuleHandler<"proxy"> = /* @__PURE__ */ {
  ...h3Proxy,
  handler(matched) {
    const proxyMiddleware = h3Proxy.handler(matched);
    return (event, next) => {
      if (isWebsocketProxyResolution(event)) {
        return next();
      }
      return proxyMiddleware(event, next);
    };
  },
};
