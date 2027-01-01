import { isCatchAllRoute, Router } from "../routing.ts";
import { joinURL } from "ufo";
import type { Nitro, NitroEventHandler } from "nitro/types";

const targetRouters = new WeakMap<Nitro, Router<true>>();

export function matchesRouteTarget(nitro: Nitro, handler: NitroEventHandler): boolean {
  if (!nitro.options._routeTarget) {
    return true;
  }
  if (!handler.handler || (!handler.method && (!handler.route || isCatchAllRoute(handler.route)))) {
    return true;
  }
  const declaration = nitro.options.experimental.routeTargets?.[nitro.options._routeTarget];
  if (!declaration) {
    return false;
  }
  const routes = declaration.routes;
  let matcher = targetRouters.get(nitro);
  if (!matcher) {
    matcher = new Router<true>("");
    matcher._update(
      routes.map((pattern) => ({
        method: "",
        route: joinURL(nitro.options.baseURL, pattern),
        data: true,
      }))
    );
    targetRouters.set(nitro, matcher);
  }
  return matcher.match(handler.method || "", handler.route || "/**") === true;
}
