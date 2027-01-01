import type { ServerRequest } from "srvx";

const FUNCTION_PATHS = ["/.netlify/functions/server", "/.netlify/edge-functions/server"];
const PATH_HEADER = "x-netlify-original-pathname";
const SEARCH_HEADER = "x-netlify-original-search";

/** Netlify rewrites to a function endpoint but forwards the original URL here. */
export function restoreRewrittenRequest(req: Request): Request {
  const url = new URL(req.url);
  if (!FUNCTION_PATHS.some((path) => url.pathname === path || url.pathname === path + "/")) {
    return req;
  }
  const pathname = req.headers.get(PATH_HEADER);
  const search = req.headers.get(SEARCH_HEADER);
  if (!pathname?.startsWith("/") || pathname.startsWith("//")) {
    return req;
  }
  let originalURL: URL;
  try {
    originalURL = new URL(pathname + (search ? `?${search}` : ""), url);
  } catch {
    return req;
  }
  if (originalURL.origin !== url.origin) {
    return req;
  }
  const rewritten = new Request(originalURL, req) as ServerRequest;
  rewritten.headers.delete(PATH_HEADER);
  rewritten.headers.delete(SEARCH_HEADER);
  rewritten.context = (req as ServerRequest).context;
  rewritten.runtime = (req as ServerRequest).runtime;
  rewritten.waitUntil = (req as ServerRequest).waitUntil;
  rewritten.ip = (req as ServerRequest).ip;
  return rewritten;
}
