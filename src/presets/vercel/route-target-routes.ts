import { joinURL } from "ufo";
import { routeToRegExp } from "rou3";
import type { NitroRouteTarget } from "nitro/types";
import type { VercelBuildRoute } from "./types.ts";

export function getVercelTargetRoutes(
  routes: [string, NitroRouteTarget][],
  baseURL: string
): VercelBuildRoute[] {
  return routes.flatMap(([target, declaration]) =>
    declaration.routes.map((route) => ({
      src: routeToRegExp(joinURL(baseURL, route)).source,
      dest: `/${getVercelFunctionName(target)}`,
    }))
  );
}

export function getVercelFunctionName(target: string): string {
  if (!/^[A-Za-z0-9_-]+$/.test(target)) {
    throw new Error(`Invalid route target name \`${target}\`. Use letters, numbers, _ or -.`);
  }
  return target === "node" ? "__server" : `__${target}`;
}
