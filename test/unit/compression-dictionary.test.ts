import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { promisify } from "node:util";
import {
  brotliCompressSync,
  brotliDecompress,
  brotliDecompressSync,
  zstdCompress,
  zstdDecompress,
} from "node:zlib";
import { join } from "pathe";
import { describe, expect, it, vi } from "vitest";
import type { Nitro } from "nitro/types";
import { compressPublicAssets } from "../../src/utils/compress.ts";

const decompressZstd = promisify(zstdDecompress);
const decompressBrotli = promisify(brotliDecompress);
const dictionary = "shared response vocabulary and repeated static content";
const contents = `${dictionary}\n`.repeat(25);
const hasZstd = typeof zstdCompress === "function";
const hasDictionaryBrotli = probeRawBrotliDictionary();

async function fixture(encodings: Array<"dcz" | "dcb"> = ["dcz"]) {
  const rootDir = await mkdtemp(join(tmpdir(), "nitro-dictionary-build-"));
  const outputDir = join(rootDir, ".output/public");
  await mkdir(outputDir, { recursive: true });
  await writeFile(join(outputDir, "shared.js"), dictionary);
  await writeFile(join(outputDir, "app.js"), contents);
  await writeFile(join(outputDir, "standalone.js"), contents);
  const nitro = {
    logger: { warn: vi.fn() },
    hooks: { hook: vi.fn() },
    options: {
      rootDir,
      baseURL: "/",
      serveStatic: true,
      publicAssets: [{ dir: rootDir, baseURL: "/", fallthrough: true }],
      output: { publicDir: outputDir },
      experimental: {
        compressionDictionary: [
          {
            source: "/shared.js",
            match: "/app.js",
            glob: "app.js",
            encodings,
          },
        ],
      },
      compressPublicAssets: false,
    },
  } as unknown as Nitro;
  return { nitro, outputDir };
}

function probeRawBrotliDictionary() {
  const probeDictionary = Buffer.from(dictionary.repeat(10));
  const probeContent = Buffer.concat([probeDictionary, Buffer.from("nitro")]);
  try {
    const encoded = brotliCompressSync(probeContent, {
      dictionary: probeDictionary,
    } as any);
    try {
      brotliDecompressSync(encoded);
      return false;
    } catch {}
    return brotliDecompressSync(encoded, { dictionary: probeDictionary } as any).equals(
      probeContent
    );
  } catch {
    return false;
  }
}

describe.runIf(hasZstd)("compression dictionary build", () => {
  it("enables only configured static dictionary encodings and verifies their frames", async () => {
    const { nitro, outputDir } = await fixture();
    await compressPublicAssets(nitro);

    const frame = await readFile(join(outputDir, "app.js.dcz"));
    expect(frame.subarray(0, 8)).toEqual(Buffer.from([0x5e, 0x2a, 0x4d, 0x18, 0x20, 0, 0, 0]));
    expect(frame.subarray(8, 40)).toEqual(createHash("sha256").update(dictionary).digest());
    await expect(
      decompressZstd(frame.subarray(40), { dictionary: Buffer.from(dictionary) } as any)
    ).resolves.toEqual(Buffer.from(contents));
    await expect(readFile(join(outputDir, "app.js.gz"))).rejects.toMatchObject({ code: "ENOENT" });
    await expect(readFile(join(outputDir, "standalone.js.dcz"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("revalidates cached variants against the current source and target", async () => {
    const { nitro, outputDir } = await fixture();
    const targetFile = join(outputDir, "app.js");
    const initialTime = new Date(Math.floor(Date.now() / 1000) * 1000);
    await utimes(targetFile, initialTime, initialTime);
    await compressPublicAssets(nitro);
    const sidecarFile = targetFile + ".dcz";
    const oldTime = new Date(initialTime.getTime() - 10_000);
    await utimes(sidecarFile, oldTime, oldTime);

    await compressPublicAssets(nitro);
    expect((await stat(sidecarFile)).mtimeMs).toBe((await stat(targetFile)).mtimeMs);

    const nextDictionary = `${dictionary} version 2`;
    const nextContents = `${nextDictionary}\n`.repeat(25);
    await writeFile(join(outputDir, "shared.js"), nextDictionary);
    await writeFile(targetFile, nextContents);
    await compressPublicAssets(nitro);
    const updated = await readFile(sidecarFile);
    expect(updated.subarray(8, 40)).toEqual(createHash("sha256").update(nextDictionary).digest());
    await expect(
      decompressZstd(updated.subarray(40), { dictionary: Buffer.from(nextDictionary) } as any)
    ).resolves.toEqual(Buffer.from(nextContents));

    await writeFile(sidecarFile, Buffer.concat([updated.subarray(0, 40), Buffer.from("corrupt")]));
    await compressPublicAssets(nitro);
    await expect(readFile(sidecarFile)).resolves.toEqual(updated);
  });

  it.runIf(!hasDictionaryBrotli)(
    "reports an unavailable raw Brotli codec without writing unframed output",
    async () => {
      const { nitro, outputDir } = await fixture(["dcb"]);
      await compressPublicAssets(nitro);
      expect(nitro.logger.warn).toHaveBeenCalledWith(expect.stringContaining("Brotli"));
      await expect(readFile(join(outputDir, "app.js.dcb"))).rejects.toMatchObject({
        code: "ENOENT",
      });
      await expect(readFile(join(outputDir, "app.js.dcz"))).rejects.toMatchObject({
        code: "ENOENT",
      });
    }
  );

  it.runIf(hasDictionaryBrotli)(
    "uses RFC Brotli shared dictionaries when Node supports them",
    async () => {
      const { nitro, outputDir } = await fixture(["dcb"]);
      await compressPublicAssets(nitro);
      const frame = await readFile(join(outputDir, "app.js.dcb"));
      expect(frame.subarray(0, 4)).toEqual(Buffer.from([0xff, 0x44, 0x43, 0x42]));
      expect(frame.subarray(4, 36)).toEqual(createHash("sha256").update(dictionary).digest());
      await expect(
        decompressBrotli(frame.subarray(36), { dictionary: Buffer.from(dictionary) } as any)
      ).resolves.toEqual(Buffer.from(contents));
    }
  );
});
