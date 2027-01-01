import { createHash } from "node:crypto";
import { promises as fsp } from "node:fs";
import { glob } from "tinyglobby";
import { isAbsolute, relative, resolve } from "pathe";
import type { Nitro, PublicAssetCompressionDictionary } from "nitro/types";
import { compressDictionaryAsset } from "./_dictionary-asset.ts";
import { setDictionaryMetadata, type DictionaryManifest } from "./_dictionary-metadata.ts";
import { isCompressibleFile } from "./_compressible-file.ts";
import { publicAssetId } from "./_public-asset-file.ts";
import type { DictionaryEncoding } from "./_dictionary-codecs.ts";

type ResolvedPublicAssetCompressionDictionary = PublicAssetCompressionDictionary & {
  match: string;
  glob: string | string[];
};

export async function compressDictionaryAssets(nitro: Nitro, { files }: { files: string[] }) {
  const configs = (nitro.options.experimental?.compressionDictionary ||
    []) as ResolvedPublicAssetCompressionDictionary[];
  if (!configs || !Array.isArray(configs)) {
    throw new TypeError("`experimental.compressionDictionary` must be an array.");
  }
  const metadata: DictionaryManifest = { targets: {}, sources: {} };
  setDictionaryMetadata(nitro, metadata);
  if (!configs.length) {
    return;
  }
  if (nitro.options.dev || !nitro.options.serveStatic) {
    nitro.logger.warn(
      "Compression dictionaries require production `serveStatic`; none were generated."
    );
    return;
  }

  const byId = new Map<string, string>();
  for (const file of [...files].sort()) {
    const id = publicAssetId(nitro.options.baseURL, file);
    if (!byId.has(id)) {
      byId.set(id, file);
    }
  }
  const publicFiles = new Set(files);
  const sourceMatches = new Map<string, string>();
  const candidates = new Map<
    string,
    {
      file: string;
      sourceFile: string;
      hash: string;
      match: string;
      encodings: DictionaryEncoding[];
    }
  >();

  for (const [index, config] of configs.entries()) {
    validateConfig(config, index);
    const source = await readSource(nitro, config, byId);
    const previousMatch = sourceMatches.get(source.file);
    if (previousMatch && previousMatch !== config.match) {
      throw new Error(
        `Compression dictionary \`${config.source}\` is configured with multiple match patterns.`
      );
    }
    sourceMatches.set(source.file, config.match);

    const matches = await glob(config.glob, {
      cwd: nitro.options.output.publicDir,
      absolute: false,
      dot: true,
      followSymbolicLinks: false,
      ignore: ["**/*.gz", "**/*.br", "**/*.zst", "**/*.dcb", "**/*.dcz"],
    });
    for (const file of matches.sort()) {
      if (
        file === source.file ||
        !publicFiles.has(file) ||
        byId.get(publicAssetId(nitro.options.baseURL, file)) !== file ||
        !isCompressibleFile(file)
      ) {
        continue;
      }
      if (!(await containFile(nitro.options.output.publicDir, file))) {
        nitro.logger.warn(`Skipping unsafe compression-dictionary target \`${file}\`.`);
        continue;
      }
      if (candidates.has(file)) {
        throw new Error(
          `Multiple compression dictionaries match \`${file}\`; use non-overlapping globs.`
        );
      }
      candidates.set(file, {
        file,
        sourceFile: source.file,
        hash: source.hash,
        match: config.match,
        encodings: config.encodings || ["dcb", "dcz"],
      });
    }
  }

  for (const candidate of candidates.values()) {
    const result = await compressDictionaryAsset(nitro, candidate, (message) =>
      nitro.logger.warn(message)
    );
    if (result?.targets) {
      Object.assign(metadata.targets, result.targets);
    }
    if (result?.sources) {
      Object.assign(metadata.sources, result.sources);
    }
  }
}

async function readSource(
  nitro: Nitro,
  config: PublicAssetCompressionDictionary,
  files: Map<string, string>
): Promise<{ file: string; hash: string }> {
  const id = publicAssetId(nitro.options.baseURL, config.source.replace(/^\/+/, ""));
  const file = files.get(id);
  if (!file) {
    throw new Error(`Compression dictionary \`${config.source}\` is not a public asset.`);
  }
  const filePath = await containFile(nitro.options.output.publicDir, file);
  if (!filePath) {
    throw new Error(
      `Compression dictionary \`${config.source}\` must be a regular file inside the public directory.`
    );
  }
  const bytes = await fsp.readFile(filePath);
  if (!bytes.length) {
    throw new Error(`Compression dictionary \`${config.source}\` is empty.`);
  }
  return { file, hash: createHash("sha256").update(bytes).digest("base64") };
}

function validateConfig(config: PublicAssetCompressionDictionary, index: number) {
  const prefix = `experimental.compressionDictionary[${index}]`;
  if (!config.source || typeof config.source !== "string") {
    throw new TypeError(`${prefix}.source must be a non-empty string.`);
  }
  if (!config || typeof config !== "object" || Array.isArray(config)) {
    throw new TypeError(`${prefix} must be an object.`);
  }
  validatePath(config.source, `${prefix}.source`, false);
  validatePath(config.match, `${prefix}.match`, true);
  if (typeof URLPattern === "function") {
    let pattern: URLPattern;
    try {
      pattern = new URLPattern({ pathname: config.match });
    } catch (error) {
      throw new TypeError(`${prefix}.match is not a valid URL Pattern pathname.`, {
        cause: error,
      });
    }
    if (pattern.hasRegExpGroups) {
      throw new TypeError(`${prefix}.match cannot contain regular expressions.`);
    }
  }
  if (typeof config.glob !== "string" && !Array.isArray(config.glob)) {
    throw new TypeError(`${prefix}.glob must be a glob string or an array of glob strings.`);
  }
  for (const value of [config.glob].flat()) {
    validatePath(value, `${prefix}.glob`, false);
  }
  if (
    config.encodings &&
    (!Array.isArray(config.encodings) || new Set(config.encodings).size !== config.encodings.length)
  ) {
    throw new TypeError(`${prefix}.encodings must contain each supported encoding only once.`);
  }
  for (const encoding of config.encodings || ["dcb", "dcz"]) {
    if (encoding !== "dcb" && encoding !== "dcz") {
      throw new TypeError(`${prefix}.encodings only supports "dcb" and "dcz".`);
    }
  }
}

function validatePath(value: string, name: string, pattern: boolean) {
  if (
    typeof value !== "string" ||
    !value ||
    (pattern
      ? !/^[\x21-\x7e]+$/.test(value) || /[\\"'<>?#()]/.test(value)
      : !/^[^\x00-\x20\x7f\\"'<>?#()]+$/.test(value)) ||
    value.split("/").includes("..") ||
    (!value.startsWith("/") && name.endsWith(".source")) ||
    (!value.startsWith("/") && pattern) ||
    (name.endsWith(".glob") && value.startsWith("/"))
  ) {
    throw new TypeError(`Invalid ${name}: ${JSON.stringify(value)}`);
  }
}

async function containFile(root: string, file: string): Promise<string | undefined> {
  const path = resolve(root, file);
  if (!inside(root, path)) {
    return;
  }
  try {
    const [realRoot, stat] = await Promise.all([fsp.realpath(root), fsp.lstat(path)]);
    if (!stat.isFile() || stat.isSymbolicLink()) {
      return;
    }
    const actual = await fsp.realpath(path);
    return inside(realRoot, actual) ? actual : undefined;
  } catch {
    return;
  }
}

function inside(root: string, path: string): boolean {
  const rel = relative(root, path);
  return !!rel && rel !== ".." && !rel.startsWith("../") && !isAbsolute(rel);
}
