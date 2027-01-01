import { promises as fsp } from "node:fs";
import type { Nitro, PublicAsset, PublicAssetVariant } from "nitro/types";
import { createRouteRulesMatcher, normalizeRouteRules } from "h3/rules";
import { glob } from "tinyglobby";
import { resolve } from "pathe";
import { hasAccessOverlap } from "../_utils/routes.ts";
import { publicAssetId } from "../../utils/_public-asset-file.ts";
import { ENCODING_EXTS } from "../../utils/compress.ts";

export function hasStaticFileAccess(nitro: Nitro, file: string): boolean {
  const ext = Object.values(ENCODING_EXTS).find((ext) => file.endsWith(ext));
  return hasAccessOverlap(
    publicAssetId(nitro.options.baseURL, ext ? file.slice(0, -ext.length) : file),
    Object.entries(nitro.options.routeRules),
    { baseURL: nitro.options.baseURL }
  );
}

const MAX_FILE_SIZE = 1024 * 1024;
const MAX_TOTAL_SIZE = 10 * 1024 * 1024;

export function hasStaticAssetAccess(nitro: Nitro): boolean {
  return Object.values(nitro.options.routeRules).some(
    (rules) => rules.access === "internal" || rules.access === "external"
  );
}

export function usesStaticAssetAccess(nitro: Nitro): boolean {
  return (
    (nitro.options.preset === "netlify" || nitro.options.preset === "netlify-edge") &&
    Boolean(nitro.options.serveStatic) &&
    hasStaticAssetAccess(nitro)
  );
}

export async function assertStaticAssetAccess(nitro: Nitro): Promise<void> {
  if (nitro.options.serveStatic || !hasStaticAssetAccess(nitro)) {
    return;
  }
  const files = await glob("**/*", {
    cwd: nitro.options.output.publicDir,
    absolute: false,
    onlyFiles: true,
    dot: true,
  });
  if (files.some((file) => hasStaticFileAccess(nitro, file))) {
    throw new Error(
      "Netlify route rules with `access` on public assets require `serveStatic: true` or `serveStatic: 'inline'`; `serveStatic: false` has no asset reader."
    );
  }
}

export async function renderNetlifyAssets(
  nitro: Nitro,
  publicManifest: Record<string, Partial<PublicAsset>>
): Promise<string> {
  const match = createRouteRulesMatcher(normalizeRouteRules(nitro.options.routeRules), {
    baseURL: nitro.options.baseURL,
    handlers: { cache: undefined, proxy: undefined },
    preMerge: false,
  });
  const entries: string[] = [];
  let totalSize = 0;
  const addFile = async (id: string, asset: PublicAssetVariant & { path: string }) => {
    totalSize += asset.size;
    if (asset.size > MAX_FILE_SIZE || totalSize > MAX_TOTAL_SIZE) {
      throw new Error(
        `Netlify protected public assets are limited to ${MAX_FILE_SIZE} bytes per file and ${MAX_TOTAL_SIZE} bytes in total. ` +
          `\`${id}\` exceeds that budget. Use an internal route for larger protected files.`
      );
    }
    const path = resolve(nitro.options.output.serverDir, asset.path);
    const data = await fsp.readFile(path);
    entries.push(`${JSON.stringify(id)}: decodeAsset(${JSON.stringify(data.toString("base64"))})`);
  };
  for (const [id, asset] of Object.entries(publicManifest)) {
    if (!match("GET", id).routeRules.access && !match("HEAD", id).routeRules.access) {
      continue;
    }
    if (asset.etag !== undefined) {
      await addFile(id, asset as PublicAssetVariant & { path: string });
    }
    for (const [encoding, variant] of Object.entries(asset.variants || {})) {
      await addFile(id + ENCODING_EXTS[encoding as keyof typeof ENCODING_EXTS], {
        ...variant,
        path: asset.path! + ENCODING_EXTS[encoding as keyof typeof ENCODING_EXTS],
      });
    }
  }
  return /* js */ `
function decodeAsset(data) {
  const binary = atob(data);
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}
const protectedData = { ${entries.join(",")} };
export function readProtectedAsset(id, { encoding } = {}) {
  return protectedData[id + (${JSON.stringify(ENCODING_EXTS)}[encoding] || "")];
}`;
}
