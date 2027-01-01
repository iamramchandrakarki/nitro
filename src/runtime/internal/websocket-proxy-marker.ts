import type { ServerRequestContext } from "srvx";

const kWsProxyResolution: unique symbol = /* @__PURE__ */ Symbol("nitro.websocketProxyResolution");

/**
 * Request-context entry marking an in-process request created while resolving
 * WebSocket hooks, so the `proxy` route rule only advances the chain instead
 * of issuing an ordinary HTTP proxy request.
 */
export function websocketProxyResolutionContext(): ServerRequestContext {
  return { [kWsProxyResolution]: true };
}

export function isWebsocketProxyResolution(context: { context?: object }): boolean {
  return (context.context as Record<symbol, unknown> | undefined)?.[kWsProxyResolution] === true;
}
