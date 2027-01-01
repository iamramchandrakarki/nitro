import { promises as fsp } from "node:fs";
import { dirname, resolve } from "pathe";
import type { Nitro } from "nitro/types";
import { ENCODING_EXTS } from "./_encoding-exts.ts";
import { createDictionaryCodec, type DictionaryEncoding } from "./_dictionary-codecs.ts";
import type { DictionaryManifest } from "./_dictionary-metadata.ts";

export interface DictionaryAssetOptions {
  file: string;
  sourceFile: string;
  hash: string;
  match: string;
  encodings: DictionaryEncoding[];
}

let temporaryId = 0;

export async function compressDictionaryAsset(
  nitro: Nitro,
  options: DictionaryAssetOptions,
  warn: (message: string) => void
): Promise<Partial<DictionaryManifest> | undefined> {
  const { file, sourceFile, match, encodings, hash } = options;
  const sourcePath = resolve(nitro.options.output.publicDir, sourceFile);
  const filePath = resolve(nitro.options.output.publicDir, file);
  const [dictionary, input, inputStat] = await Promise.all([
    fsp.readFile(sourcePath),
    fsp.readFile(filePath),
    fsp.stat(filePath),
  ]);
  if (input.length < 1024) {
    return;
  }

  const target: DictionaryManifest["targets"][string] = { hash: {} };
  for (const encoding of encodings) {
    const outputPath = filePath + ENCODING_EXTS[encoding];
    try {
      const codec = await createDictionaryCodec(encoding, dictionary, warn);
      if (!codec) {
        continue;
      }
      const existing = await readRegularFile(outputPath);
      if (existing && codec.verify(existing, input)) {
        await fsp.utimes(outputPath, inputStat.atime, inputStat.mtime);
      } else {
        const encoded = await codec.encode(input);
        await writeVerified(outputPath, encoded, inputStat);
      }
      target.hash[encoding] = hash;
    } catch (error) {
      warn(
        `Could not generate a verified ${encoding} variant of \`${file}\`; skipping it: ${
          error instanceof Error ? error.message : String(error)
        }`
      );
    }
  }
  if (!Object.keys(target.hash).length) {
    return;
  }
  return {
    targets: { [file]: target },
    sources: { [sourceFile]: { match, hash } },
  };
}

async function readRegularFile(path: string): Promise<Buffer | undefined> {
  try {
    const stat = await fsp.lstat(path);
    if (!stat.isFile() || stat.isSymbolicLink()) {
      return;
    }
    return await fsp.readFile(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return;
    }
    throw error;
  }
}

async function writeVerified(
  outputPath: string,
  data: Buffer,
  inputStat: { atime: Date; mtime: Date }
) {
  const temporary = resolve(
    dirname(outputPath),
    `.${process.pid}.${temporaryId++}.nitro-dictionary.tmp`
  );
  try {
    await fsp.writeFile(temporary, data, { flag: "wx" });
    await fsp.utimes(temporary, inputStat.atime, inputStat.mtime);
    await fsp.rename(temporary, outputPath);
  } finally {
    await fsp.rm(temporary, { force: true });
  }
}
