import type { PublicAsset, PublicAssetVariant } from "nitro/types";
import assets from "#nitro/virtual/public-assets-data";

export type ServedAsset = {
  id: string;
  asset: PublicAsset;
  headers?: Record<string, string>;
};

type Entry = Pick<PublicAsset, "type" | "path"> &
  Partial<PublicAsset> & { _served?: ServedAsset; variants?: Record<string, Variant> };

type Variant = PublicAssetVariant & { _served?: ServedAsset };

/**
 * Extensions of the compressed copies by encoding (as written by the build): no others are served.
 * Ordered by our own preference on equal client weights.
 */
export const ENCODING_EXTS: Record<string, string | undefined> = Object.assign(
  Object.create(null),
  { br: ".br", gzip: ".gz", zstd: ".zst", dcb: ".dcb", dcz: ".dcz" }
);

export interface PublicAssetsLookup {
  hasAsset(id: string): boolean;
  /** Whether a file of the public dir is named like `id`, or is the `index.html` of the directory `id` */
  isAssetFile(id: string): boolean;
  /** Whether the response for a request id depends on its `Accept-Encoding` */
  hasEncodedVariants(id: string): boolean;
  /** Whether the response for a request id depends on `Available-Dictionary`. */
  hasDictionaryVariants(id: string): boolean;
  /** Served file for the first encoding (most preferred first, `''` for none) that has one */
  resolveAsset(
    id: string,
    encodings: readonly string[],
    dictionaryHash?: string
  ): ServedAsset | undefined;
}

export function createPublicAssetsLookup(manifest: Record<string, Entry>): PublicAssetsLookup {
  // Request paths are new strings: a `Map` finds them faster than the keys of a large object
  let entries: Map<string, Entry> | undefined;
  // Directory request ids (`/docs`, `/`) to the id of their `index.html`
  let dirs: Map<string, string>;

  function load(): Map<string, Entry> {
    entries = new Map();
    dirs = new Map();
    for (const id in manifest) {
      entries.set(id, manifest[id]);
      if (id.endsWith("/index.html")) {
        const dir = id.slice(0, -"/index.html".length) || "/";
        dirs.set(dir, id);
        // A request that is not an asset then misses a single lookup
        if (!(dir in manifest)) {
          entries.set(dir, DIR);
        }
      }
    }
    return entries;
  }

  // Compressed copy requested by its own name (`/foo.css.br`), served as is. It runs for every
  // request that is not an asset, so the extensions of `ENCODING_EXTS` are inlined behind a check
  // of the position of their dot: a loop, or `endsWith` for each of them, is slower.
  function resolveCopy(
    id: string,
    dictionaryHash?: string,
    encodings?: readonly string[]
  ): ServedAsset | undefined {
    const n = id.length;
    const encoding =
      id.charCodeAt(n - 3) === 46 /* . */
        ? id.endsWith("br")
          ? "br"
          : id.endsWith("gz")
            ? "gzip"
            : undefined
        : id.charCodeAt(n - 4) === 46
          ? id.endsWith("zst")
            ? "zstd"
            : id.endsWith("dcb")
              ? "dcb"
              : id.endsWith("dcz")
                ? "dcz"
                : undefined
          : undefined;
    if (encoding) {
      const plainId = id.slice(0, -ENCODING_EXTS[encoding]!.length);
      const entry = entries!.get(plainId);
      if (
        (encoding === "dcb" || encoding === "dcz") &&
        encodings &&
        !encodings.includes(encoding)
      ) {
        return;
      }
      return entry && serve(plainId, entry, encoding, dictionaryHash);
    }
  }

  return {
    hasAsset(id: string): boolean {
      const map = entries || load();
      if (map.has(id)) {
        return true;
      }
      if (id.endsWith("dcb") || id.endsWith("dcz")) {
        const entry = map.get(id.slice(0, -4));
        return !!(entry?.variants?.dcb?.dictionary || entry?.variants?.dcz?.dictionary);
      }
      return !!resolveCopy(id);
    },

    isAssetFile(id: string): boolean {
      const map = entries || load();
      const entry = map.get(id);
      if (entry?.etag !== undefined) {
        return true;
      }
      // Directory ids are in the map (without a trailing slash): others miss a single lookup
      if (entry || id.endsWith("/")) {
        const dir = id.length > 1 && id.endsWith("/") ? id.slice(0, -1) : id;
        if (map.get(dirs.get(dir)!)?.etag !== undefined) {
          return true;
        }
      }
      return !!resolveCopy(id);
    },

    hasEncodedVariants(id: string): boolean {
      const map = entries || load();
      return !!(map.get(id)?.variants || map.get(dirs.get(id)!)?.variants);
    },

    hasDictionaryVariants(id: string): boolean {
      const map = entries || load();
      const extension = id.slice(-4);
      if (extension === ".dcb" || extension === ".dcz") {
        const entry = map.get(id.slice(0, -4));
        if (entry?.variants?.[extension.slice(1)]?.dictionary) {
          return true;
        }
      }
      const found = map.get(id);
      const entry = found === DIR ? undefined : found;
      const indexId = dirs.get(id);
      const index = indexId ? map.get(indexId) : undefined;
      return hasDictionaryVariantsIn(entry) || hasDictionaryVariantsIn(index);
    },

    resolveAsset(id: string, encodings: readonly string[], dictionaryHash?: string) {
      const map = entries || load();
      const found = map.get(id);
      const entry = found === DIR ? undefined : found;
      const indexId = dirs.get(id);
      const index = indexId ? map.get(indexId) : undefined;
      for (const encoding of encodings) {
        const served =
          (entry && serve(id, entry, encoding, dictionaryHash)) ||
          (!encoding && resolveCopy(id, dictionaryHash, encodings)) ||
          (index && serve(indexId!, index, encoding, dictionaryHash));
        if (served) {
          return served;
        }
      }
    },
  };
}

// Entry of a directory id that is not a file: it has no file and no variants to serve
const DIR = {} as Entry;

const lookup = createPublicAssetsLookup(assets as Record<string, Entry>);

export const hasAsset: PublicAssetsLookup["hasAsset"] = lookup.hasAsset;
export const isAssetFile: PublicAssetsLookup["isAssetFile"] = lookup.isAssetFile;
export const hasEncodedVariants: PublicAssetsLookup["hasEncodedVariants"] =
  lookup.hasEncodedVariants;
export const hasDictionaryVariants: PublicAssetsLookup["hasDictionaryVariants"] =
  lookup.hasDictionaryVariants.bind(lookup);
export const resolveAsset: PublicAssetsLookup["resolveAsset"] = lookup.resolveAsset;

function hasDictionaryVariantsIn(entry: Entry | undefined): boolean {
  return !!(entry && (entry.variants?.dcb?.dictionary || entry.variants?.dcz?.dictionary));
}

// File of an entry for an encoding (`''` for its plain file), with the entry id to read it
function serve(
  id: string,
  entry: Entry,
  encoding: string,
  dictionaryHash?: string
): ServedAsset | undefined {
  if (!encoding) {
    if (entry.etag === undefined) {
      return;
    }
    const served = (entry._served ??= { id, asset: entry as PublicAsset });
    served.headers = dictionaryHeaders(entry);
    return served;
  }
  const ext = ENCODING_EXTS[encoding];
  const variant = ext && entry.variants?.[encoding];
  if (!variant) {
    return;
  }
  if (
    (encoding === "dcb" || encoding === "dcz") &&
    (dictionaryHash === undefined || variant.dictionary?.hash !== dictionaryHash)
  ) {
    return;
  }
  const served = (variant._served ??= {
    id,
    asset: {
      type: entry.type,
      encoding,
      etag: variant.etag,
      mtime: (variant.mtime ?? entry.mtime)!,
      size: variant.size,
      path: entry.path + ext,
    },
  });
  served.headers = dictionaryHeaders(entry);
  return served;
}

function dictionaryHeaders(entry: Entry): Record<string, string> | undefined {
  if (entry.dictionary) {
    return { "use-as-dictionary": `match=${JSON.stringify(entry.dictionary.match)}, type="raw"` };
  }
}
