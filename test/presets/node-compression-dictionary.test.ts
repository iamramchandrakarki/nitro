import { createHash } from "node:crypto";
import zlib from "node:zlib";
import { readFile } from "node:fs/promises";
import { resolve } from "pathe";
import { describe, expect, it } from "vitest";
import { setupTest, startServer } from "../tests.ts";

describe("nitro:compression-dictionary:http", async () => {
  const hasZstd = typeof zlib.zstdDecompressSync === "function";
  let generatedBeforePrerender: Buffer | undefined;
  const ctx = await setupTest("node-middleware", {
    outDirSuffix: "-compression-dictionary",
    config: {
      serveStatic: true,
      compressPublicAssets: false,
      experimental: {
        compressionDictionary: [
          {
            source: "/compression-dictionary-source.js",
            match: "/compression-dictionary-app.js",
            glob: "compression-dictionary-app.js",
            encodings: ["dcz"],
          },
        ],
      },
      hooks: {
        "prerender:init": async (prerenderer) => {
          if (hasZstd) {
            generatedBeforePrerender = await readFile(
              resolve(prerenderer.options.output.publicDir, "compression-dictionary-app.js.dcz")
            );
          }
        },
      },
    },
  });
  const { middleware } = await import(resolve(ctx.outDir, "server/index.mjs"));
  await startServer(ctx, middleware);

  const dictionary = await readFile(
    resolve(ctx.rootDir, "public/compression-dictionary-source.js")
  );
  const content = await readFile(resolve(ctx.rootDir, "public/compression-dictionary-app.js"));
  const hash = createHash("sha256").update(dictionary).digest("base64");
  const wrongHash = createHash("sha256").update(content).digest("base64");
  const target = "/compression-dictionary-app.js";
  const source = "/compression-dictionary-source.js";
  const negotiationHeaders = {
    "Accept-Encoding": "dcz",
    "Available-Dictionary": `:${hash}:`,
  };

  it.skipIf(!hasZstd)(
    "generates before prerendering and negotiates only with a matching dictionary",
    async () => {
      const encoded = await ctx.fetch(target, { headers: negotiationHeaders });
      expect(encoded.headers.get("content-encoding")).toBe("dcz");
      expect(encoded.headers.get("vary")).toContain("Available-Dictionary");
      const compressed = Buffer.from(await encoded.arrayBuffer());
      expect(compressed.subarray(0, 8)).toEqual(
        Buffer.from([0x5e, 0x2a, 0x4d, 0x18, 0x20, 0, 0, 0])
      );
      expect(compressed.subarray(8, 40)).toEqual(createHash("sha256").update(dictionary).digest());
      expect(generatedBeforePrerender).toEqual(compressed);
      expect(zlib.zstdDecompressSync(compressed.subarray(40), { dictionary }).equals(content)).toBe(
        true
      );

      const fallbacks: Record<string, string>[] = [
        {},
        { "Accept-Encoding": "dcz" },
        { "Available-Dictionary": `:${hash}:` },
        { ...negotiationHeaders, "Available-Dictionary": `:${wrongHash}:` },
        { ...negotiationHeaders, "Available-Dictionary": hash },
      ];
      for (const headers of fallbacks) {
        const response = await ctx.fetch(target, { headers });
        expect(response.headers.get("content-encoding")).toBeNull();
        expect(Buffer.from(await response.arrayBuffer())).toEqual(content);
      }

      const direct = await ctx.fetch(target + ".dcz", { headers: negotiationHeaders });
      expect(direct.headers.get("content-encoding")).toBe("dcz");
      expect(new Set(direct.headers.get("vary")?.split(", "))).toEqual(
        new Set(["Accept-Encoding", "Available-Dictionary"])
      );
      expect(Buffer.from(await direct.arrayBuffer())).toEqual(compressed);

      for (const headers of [
        { "Accept-Encoding": "dcz" },
        { "Available-Dictionary": `:${hash}:` },
        { ...negotiationHeaders, "Available-Dictionary": `:${wrongHash}:` },
      ] as Record<string, string>[]) {
        const response = await ctx.fetch(target + ".dcz", { headers });
        expect(response.headers.get("content-encoding")).toBeNull();
        expect(new Set(response.headers.get("vary")?.split(", "))).toEqual(
          new Set(["Accept-Encoding", "Available-Dictionary"])
        );
        expect(Buffer.from(await response.arrayBuffer())).not.toEqual(compressed);
      }
    }
  );

  it.skipIf(!hasZstd)("advertises only configured source responses", async () => {
    const dictionaryResponse = await ctx.fetch(source);
    expect(dictionaryResponse.headers.get("use-as-dictionary")).toBe(
      `match="${target}", type="raw"`
    );
    expect(Buffer.from(await dictionaryResponse.arrayBuffer())).toEqual(dictionary);

    const targetResponse = await ctx.fetch(target);
    expect(targetResponse.headers.get("use-as-dictionary")).toBeNull();
  });
});
