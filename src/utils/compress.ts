import { existsSync } from "node:fs";
import fsp from "node:fs/promises";
import zlib from "node:zlib";
import { glob } from "tinyglobby";
import mime from "mime";
import type { Nitro } from "nitro/types";
import { resolve } from "pathe";
import { compressDictionaryAssets } from "./_compress-dictionary.ts";
import { ENCODING_EXTS } from "./_encoding-exts.ts";
import { isCompressibleFile } from "./_compressible-file.ts";

export { ENCODING_EXTS } from "./_encoding-exts.ts";
export { isCompressibleFile } from "./_compressible-file.ts";

const DEFAULT_BROTLI_QUALITY = 10;

export async function compressPublicAssets(nitro: Nitro) {
  const compressPublicAssets = nitro.options.compressPublicAssets;
  const compressionDictionary = nitro.options.experimental?.compressionDictionary;
  if (nitro.options.dev || (compressPublicAssets === false && !compressionDictionary?.length)) {
    return;
  }

  const publicFiles = await glob("**", {
    cwd: nitro.options.output.publicDir,
    absolute: false,
    dot: true,
    ignore: Object.values(ENCODING_EXTS).map((ext) => `**/*${ext}`),
  });
  if (compressionDictionary?.length) {
    await compressDictionaryAssets(nitro, { files: publicFiles });
  }
  if (compressPublicAssets === false) {
    return;
  }

  const {
    gzip = false,
    brotli = false,
    zstd = false,
  } = compressPublicAssets === true
    ? { gzip: true, brotli: true, zstd: true }
    : compressPublicAssets;
  const brotliQuality =
    (typeof brotli === "object" ? brotli.quality : undefined) ?? DEFAULT_BROTLI_QUALITY;
  const zstdSupported = zlib.zstdCompress !== undefined;

  await Promise.all(
    publicFiles.map(async (fileName) => {
      const filePath = resolve(nitro.options.output.publicDir, fileName);

      if (!isCompressibleFile(fileName)) {
        return;
      }
      const mimeType = mime.getType(fileName) || "text/plain";

      if (
        (gzip && existsSync(filePath + ENCODING_EXTS.gzip)) ||
        (brotli && existsSync(filePath + ENCODING_EXTS.br)) ||
        (zstd && zstdSupported && existsSync(filePath + ENCODING_EXTS.zstd))
      ) {
        return;
      }

      const { size } = await fsp.stat(filePath);
      if (size < 1024) {
        return;
      }

      const fileContents = await fsp.readFile(filePath);

      const encodings = [
        gzip && ("gzip" as const),
        brotli && ("br" as const),
        zstd && zstdSupported && ("zstd" as const),
      ].filter((v): v is "gzip" | "br" | "zstd" => v !== false);

      await Promise.all(
        encodings.map(async (encoding) => {
          const suffix = ENCODING_EXTS[encoding];
          const compressedPath = filePath + suffix;
          if (existsSync(compressedPath)) {
            return;
          }
          const brotliOptions = {
            params: {
              [zlib.constants.BROTLI_PARAM_MODE]: isTextMime(mimeType)
                ? zlib.constants.BROTLI_MODE_TEXT
                : zlib.constants.BROTLI_MODE_GENERIC,
              [zlib.constants.BROTLI_PARAM_QUALITY]: brotliQuality,
              [zlib.constants.BROTLI_PARAM_SIZE_HINT]: fileContents.length,
            },
          };
          const compressedBuff: Buffer = await new Promise((resolve, reject) => {
            const cb = (error: Error | null, result: Buffer) =>
              error ? reject(error) : resolve(result);
            if (encoding === "gzip") {
              zlib.gzip(fileContents, cb);
            } else if (encoding === "br") {
              zlib.brotliCompress(fileContents, brotliOptions, cb);
            } else if (zstdSupported) {
              zlib.zstdCompress(fileContents, cb);
            }
          });
          await fsp.writeFile(compressedPath, compressedBuff);
        })
      );
    })
  );
}

function isTextMime(mimeType: string) {
  return /text|javascript|json|xml/.test(mimeType);
}
