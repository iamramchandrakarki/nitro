import { defineHandler } from "h3";
import { getRouteRules } from "nitro/app";
import type { ServerRequest } from "srvx";
import { hasRouteAccess } from "#nitro/runtime/route-rule-handlers";
import { isPublicAssetURL } from "#nitro/virtual/public-assets";
import { fetchPublicAsset } from "./_module-handler.ts";

type AssetsBinding = { fetch: (request: any) => Promise<any> };

export default defineHandler((event) => {
  const assets = event.req.runtime?.cloudflare?.env?.ASSETS;
  return assets
    ? fetchProtectedAsset(event.req as ServerRequest, assets as AssetsBinding)
    : undefined;
});

export async function fetchProtectedAsset(
  request: ServerRequest,
  assets: AssetsBinding
): Promise<Response | undefined> {
  const pathname = new URL(request.url).pathname;
  const { access } = getRouteRules(request.method, pathname).routeRules;
  if (!access || !isPublicAssetURL(pathname)) {
    return;
  }
  if (!hasRouteAccess(access, request.context?.isSubrequest === true)) {
    return new Response(null, { status: 404 });
  }
  const response = await fetchPublicAsset(assets, request);
  return request.method === "GET" && response.status === 200
    ? withRange(response, request.headers.get("range"))
    : response;
}

async function withRange(response: Response, header: string | null): Promise<Response> {
  const match = header && /^bytes=(\d*)-(\d*)$/i.exec(header);
  if (!match || (!match[1] && !match[2])) {
    return response;
  }
  const body = await response.arrayBuffer();
  const size = body.byteLength;
  const start = match[1] ? Number(match[1]) : Math.max(size - Number(match[2]), 0);
  const end = match[1] ? Math.min(match[2] ? Number(match[2]) : size - 1, size - 1) : size - 1;
  if (start >= size || (!match[1] && Number(match[2]) === 0)) {
    const headers = new Headers(response.headers);
    headers.set("Content-Range", `bytes */${size}`);
    return new Response(null, { status: 416, headers });
  }
  if (end < start) {
    return new Response(body, response);
  }
  const headers = new Headers(response.headers);
  headers.set("Accept-Ranges", "bytes");
  headers.set("Content-Range", `bytes ${start}-${end}/${size}`);
  headers.set("Content-Length", (end - start + 1).toString());
  return new Response(body.slice(start, end + 1), { status: 206, headers });
}
