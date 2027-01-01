import { existsSync, promises as fsp } from "node:fs";
import { glob } from "tinyglobby";
import type { Nitro, PublicAssetDir } from "nitro/types";
import { dirname, join } from "pathe";
import { joinURL, withoutTrailingSlash } from "ufo";
import { escapeRegExp } from "../../utils/regex.ts";
import { isPrefixedPublicAssetDir } from "../../config/resolvers/assets.ts";
import {
  assertStaticAssetAccess,
  hasStaticAssetAccess,
  hasStaticFileAccess,
  usesStaticAssetAccess,
} from "./_access.ts";
import { publicAssetId } from "../../utils/_public-asset-file.ts";
import { getPublicAssetCorsHeaders } from "../_utils/cors.ts";
import {
  findSelfRedirectTarget,
  findShadowedRoute,
  hasAccessOverlap,
  hasHeaders,
  isWritableRedirect,
  parseRouteKey,
  routeToSplat,
  skipUnsupportedRoute,
  sortRoutes,
} from "../_utils/routes.ts";

export async function writeRedirects(nitro: Nitro) {
  let contents = "";

  const fallback =
    nitro.options.static && existsSync(join(nitro.options.output.publicDir, "404.html"))
      ? joinURL(nitro.options.baseURL, "/404.html")
      : undefined;

  // An unforced rule before a redirect keeps its paths out of it: files are served,
  // and other paths reach the server (or the 404 page of a static build).
  const excluded = new Set<string>();
  const exclude = (path: string) => {
    if (!excluded.has(path)) {
      excluded.add(path);
      contents += fallback
        ? `${path}\t${fallback}\t404\n`
        : `${path}\t${path.replace("*", ":splat")}\t200\n`;
    }
  };

  // Most specific first, as the first matching rule wins
  const routes = sortRoutes(Object.keys(nitro.options.routeRules));
  const redirects = routes.filter((key) => nitro.options.routeRules[key].redirect);
  const writtenRedirects = redirects.filter((key) => isWritableRedirect(key));
  const unwritableOptOuts = routes.filter(
    (key) => nitro.options.routeRules[key].redirect === false && !isWritableRedirect(key)
  );
  for (const key of routes) {
    const redirect = nitro.options.routeRules[key].redirect;
    if (redirect === false) {
      if (
        isWritableRedirect(key) &&
        writtenRedirects.some((route) => findShadowedRoute(route, [key]))
      ) {
        exclude(joinURL(nitro.options.baseURL, routeToSplat(key)));
      }
      continue;
    }
    if (
      !redirect ||
      hasAccessOverlap(
        key,
        routes.map((route) => [route, nitro.options.routeRules[route]])
      ) ||
      skipUnsupportedRoute(nitro, { route: key, file: "_redirects", routes: redirects })
    ) {
      continue;
    }
    let code = redirect.status;
    // TODO: Remove map when netlify support 307/308
    // Netlify _redirects currently only supports 301, 302, 404, 200.
    // Tracking: https://docs.netlify.com/manage/routing/redirects/redirect-options/
    if (code === 307) {
      code = 302;
    }
    if (code === 308) {
      code = 301;
    }
    const from = joinURL(nitro.options.baseURL, routeToSplat(key));
    const to = redirect.to.replaceAll("**", ":splat");
    const selfTarget = findSelfRedirectTarget(joinURL(nitro.options.baseURL, key), redirect.to);
    if (selfTarget && loopsAtTarget(from, to)) {
      exclude(routeToSplat(selfTarget));
    }
    const force = shouldForceRedirect(nitro, { route: key, from, to, optOuts: unwritableOptOuts });
    contents += `${from}\t${to}\t${code}${force ? "!" : ""}\n`;
  }

  if (fallback) {
    contents += `${joinURL(nitro.options.baseURL, "/*")} ${fallback} 404`;
  }

  await writePublishFile(nitro, "_redirects", contents);
}

export async function writeHeaders(nitro: Nitro) {
  let contents = "";

  for (const path of sortRoutes(Object.keys(nitro.options.routeRules))) {
    const routeRules = nitro.options.routeRules[path];
    if (
      !hasHeaders(routeRules) ||
      hasAccessOverlap(path, Object.entries(nitro.options.routeRules), {
        excludeSupersets: true,
      }) ||
      skipUnsupportedRoute(nitro, { route: path, file: "_headers" })
    ) {
      continue;
    }
    const headers = [
      joinURL(nitro.options.baseURL, routeToSplat(path)),
      ...Object.entries({ ...routeRules.headers }).map(
        ([header, value]) => `  ${header}: ${value}`
      ),
    ].join("\n");

    contents += headers + "\n";
  }

  const userHeadersPath = join(nitro.options.output.publicDir, "_headers");
  const headersFile = existsSync(userHeadersPath)
    ? await fsp.readFile(userHeadersPath, "utf8")
    : undefined;
  for (const { base, headers } of getPublicAssetCorsHeaders(nitro, { headersFile })) {
    contents +=
      [
        joinURL(nitro.options.baseURL, base, "*"),
        ...Object.entries(headers).map(([header, value]) => `  ${header}: ${value}`),
      ].join("\n") + "\n";
  }

  await writePublishFile(nitro, "_headers", contents);
}

export async function writeConfig(nitro: Nitro, configPath: string) {
  const netlify = nitro.options.netlify;
  if (Object.keys(netlify?.config || {}).length === 0) {
    await fsp.rm(configPath, { force: true });
    return;
  }
  await fsp.mkdir(dirname(configPath), { recursive: true });
  await fsp.writeFile(configPath, JSON.stringify(netlify!.config), "utf8");
}

// `/.netlify/*` is reserved for Netlify's own functions and services.
// TODO: should this be also be prefixed with baseURL?
const netlifyPaths = ["/.netlify/*"];

export function getStaticPaths(
  publicAssets: PublicAssetDir[],
  baseURL: string,
  routeRules?: Nitro["options"]["routeRules"]
): string[] {
  const paths = [
    ...netlifyPaths,
    ...publicAssets.filter(isPrefixedPublicAssetDir).map((a) => joinURL(baseURL, a.baseURL, "*")),
  ];
  if (
    routeRules &&
    Object.entries(routeRules).some(([route, rules]) =>
      hasAccessOverlap(route, Object.entries(routeRules))
    )
  ) {
    return paths.filter(
      (path) =>
        netlifyPaths.includes(path) ||
        !hasAccessOverlap(path, Object.entries(routeRules), { baseURL })
    );
  }
  return paths;
}

// This is written to the (edge) functions directory. It just re-exports the compiled handler,
// along with its config. We do this instead of compiling the entrypoint directly because
// the Netlify platform actually statically analyzes the function file to read the config;
// if we compiled the entrypoint directly, it would be chunked and wouldn't be analyzable.
//
// Public asset dirs are intentionally not excluded from the server function: with
// `preferStatic`, existing assets are still served by the CDN, while missing ones
// reach the function, which answers them with a `no-store` 404. Excluding them would
// make Netlify answer with its own 404 page, served with the `_headers` rules of the
// asset dir (https://github.com/nitrojs/nitro/issues/5035).
export async function generateNetlifyFunction(nitro: Nitro) {
  await assertStaticAssetAccess(nitro);
  return /* js */ `
export { default } from "./main.mjs";
export const config = {
  name: "server handler",
  generator: "${getGeneratorString(nitro)}",
  path: "/*",
  nodeBundler: "none",
  includedFiles: ["**"],
  excludedPath: ${JSON.stringify(await getNetlifyFunctionStaticPaths(nitro))},
  preferStatic: ${JSON.stringify(!usesStaticAssetAccess(nitro))},
};
    `.trim();
}

export async function generateNetlifyEdgeFunction(nitro: Nitro) {
  await assertStaticAssetAccess(nitro);
  return /* js */ `
export { default } from "./main.mjs";
export const config = {
  name: "edge server handler",
  generator: "${getGeneratorString(nitro)}",
  path: "/*",
  excludedPath: ${JSON.stringify(getStaticPaths(nitro.options.publicAssets, nitro.options.baseURL, nitro.options.routeRules))},
  preferStatic: ${JSON.stringify(!usesStaticAssetAccess(nitro))},
};
    `.trim();
}

export function getGeneratorString(nitro: Nitro) {
  return `${nitro.options.framework.name}@${nitro.options.framework.version}`;
}

/**
 * Write `_redirects` or `_headers` to the root of the publish directory, where
 * Netlify reads them. Access guards precede the user's `_redirects` file so
 * its matching rewrites cannot bypass the function; other user rules retain
 * their original order. Generated fallback rules follow user rules.
 *
 * Public assets are output to `dist/{{ baseURL }}`, so with a baseURL the
 * user's file is read from there and moved to the root. The root copy itself
 * is never read: it is the output of a previous build.
 */
async function writePublishFile(nitro: Nitro, name: "_redirects" | "_headers", contents: string) {
  const accessGuards = name === "_redirects" ? getAssetAccessGuards(nitro) : "";
  const sourcePath = join(nitro.options.output.publicDir, name);
  const targetPath = join(getPublishDir(nitro), name);

  if (existsSync(sourcePath)) {
    const current = await fsp.readFile(sourcePath, "utf8");
    if (sourcePath !== targetPath) {
      await fsp.rm(sourcePath);
    }
    const fallbackRE = new RegExp(
      `^(?:/|${escapeRegExp(joinURL(nitro.options.baseURL, "/"))})\\* `,
      "m"
    );
    if (fallbackRE.test(current)) {
      nitro.logger.info(
        `Not adding Nitro fallback to \`${name}\` (as an existing fallback was found).`
      );
      contents = current;
    } else {
      nitro.logger.info(`Adding Nitro fallback to \`${name}\` to handle all unmatched routes.`);
      contents = current + "\n" + contents;
    }
  }

  await fsp.writeFile(targetPath, accessGuards + contents);
}

export function getAssetAccessGuards(nitro: Nitro): string {
  if (
    (nitro.options.preset !== "netlify" && nitro.options.preset !== "netlify-edge") ||
    !hasStaticAssetAccess(nitro)
  ) {
    return "";
  }
  const rules = Object.entries(nitro.options.routeRules);
  const target =
    nitro.options.preset === "netlify-edge"
      ? "/.netlify/edge-functions/server"
      : "/.netlify/functions/server";
  return sortRoutes(rules.filter(([, rule]) => rule.access !== undefined).map(([route]) => route))
    .filter((route) =>
      nitro.options.routeRules[route].access === false
        ? hasAccessOverlap(
            route,
            rules.filter(([key]) => key !== route)
          )
        : hasAccessOverlap(route, rules)
    )
    .map((route) => {
      const path = parseRouteKey(route).path;
      if (!isWritableRedirect(path)) {
        throw new Error(
          `Netlify cannot enforce the public asset \`access\` rule \`${route}\` because its path cannot be represented in \`_redirects\`.`
        );
      }
      const source = joinURL(nitro.options.baseURL, routeToSplat(path));
      const destination = nitro.options.routeRules[route].access === false ? source : target;
      return `${source}\t${destination}\t200${destination === source ? "" : "!"}\n`;
    })
    .join("");
}

/**
 * Whether Netlify redirects a request that is already at the target of a rule
 * matching it again. It ignores a splat rule there, unless the target has a
 * query, but not a rule with only `:name` params. A target that is the same
 * path as the source, with or without a trailing slash, is ignored too.
 */
function loopsAtTarget(from: string, to: string): boolean {
  return (
    withoutTrailingSlash(from) !== withoutTrailingSlash(to) &&
    (!from.endsWith("*") || /[?#]/.test(to))
  );
}

/**
 * Whether to force (`!`) a `_redirects` rule, so that Netlify also redirects
 * where a file exists (prerendered routes, public assets), like the runtime
 * that applies route rules first. Not forced:
 * - when a more specific rule opts out with `redirect: false` in a pattern that
 *   `_redirects` cannot express, as a file there would be redirected too.
 * - when the target is the same path with or without a trailing slash, which
 *   Netlify matches as the same path, as it would redirect in a loop.
 */
function shouldForceRedirect(
  nitro: Nitro,
  opts: { route: string; from: string; to: string; optOuts: string[] }
): boolean {
  if (withoutTrailingSlash(opts.from) === withoutTrailingSlash(opts.to)) {
    return false;
  }
  const optOut = findShadowedRoute(opts.route, opts.optOuts);
  if (optOut) {
    nitro.logger.warn(
      `Not forcing route rule \`${opts.route}\` in \`_redirects\`, as the route rule \`${optOut}\` opts out of it and cannot be written there. Netlify serves files matching it instead of redirecting, but still redirects other paths.`
    );
    return false;
  }
  return true;
}

async function getNetlifyFunctionStaticPaths(nitro: Nitro): Promise<string[]> {
  if (!hasStaticAssetAccess(nitro)) {
    return netlifyPaths;
  }
  const accessRules = Object.entries(nitro.options.routeRules).filter(
    ([, rules]) => rules.access !== undefined
  );
  const files = await glob("**", {
    cwd: nitro.options.output.publicDir,
    absolute: false,
    dot: true,
  });
  return [
    ...netlifyPaths,
    ...files
      .filter(
        (file) =>
          !hasStaticFileAccess(nitro, file) ||
          !hasAccessOverlap(publicAssetId(nitro.options.baseURL, file), accessRules, {
            baseURL: nitro.options.baseURL,
            excludeSupersets: true,
          })
      )
      .map((file) => joinURL(nitro.options.baseURL, file)),
  ];
}

// Public assets are output to `dist/{{ baseURL }}`, unless `publicDir` is customized
function getPublishDir(nitro: Nitro) {
  const publicDir = withoutTrailingSlash(nitro.options.output.publicDir);
  const base = withoutTrailingSlash(nitro.options.baseURL);
  return base && publicDir.endsWith(base) ? publicDir.slice(0, -base.length) : publicDir;
}
