import "#nitro/virtual/polyfills";
import { useNitroApp, getRouteRules } from "nitro/app";
import { isPublicAssetURL } from "#nitro/virtual/public-assets";
import type { Context } from "@netlify/edge-functions";
import type { ServerRequest } from "srvx";

import { restoreRewrittenRequest } from "./_request.ts";

const nitroApp = useNitroApp();

// https://docs.netlify.com/edge-functions/api/
export default async function netlifyEdge(inboundRequest: Request, context: Context) {
  // srvx compatibility
  const req = restoreRewrittenRequest(inboundRequest) as ServerRequest;
  req.ip = context.ip;
  req.runtime ??= { name: "netlify-edge" };
  req.runtime.netlify ??= { context } as any;
  req.waitUntil ??= context.waitUntil?.bind(context);

  const url = new URL(req.url);
  const { access } = getRouteRules(req.method, url.pathname).routeRules;

  if (!access && isPublicAssetURL(url.pathname)) {
    return context.next();
  }

  if (!req.headers.has("x-forwarded-proto") && url.protocol === "https:") {
    req.headers.set("x-forwarded-proto", "https");
  }

  return nitroApp.fetch(req);
}
