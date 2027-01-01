import { createHash } from "node:crypto";
import zlib from "node:zlib";

const DCB_MAGIC = Buffer.from([0xff, 0x44, 0x43, 0x42]);
const DCZ_MAGIC = Buffer.from([0x5e, 0x2a, 0x4d, 0x18, 0x20, 0, 0, 0]);

export type DictionaryEncoding = "dcb" | "dcz";

export interface DictionaryCodec {
  encode: (input: Buffer) => Promise<Buffer>;
  verify: (data: Buffer, input: Buffer) => boolean;
}

export async function createDictionaryCodec(
  encoding: DictionaryEncoding,
  dictionary: Buffer,
  onUnsupported: (message: string) => void
): Promise<DictionaryCodec | undefined> {
  const digest = createHash("sha256").update(dictionary).digest();
  if (encoding === "dcb") {
    if (!(await supportsRawBrotliDictionary())) {
      onUnsupported(
        "The installed node:zlib Brotli codec does not support raw dictionaries; skipping dcb variants."
      );
      return;
    }
    const verify = (data: Buffer, input: Buffer) =>
      data.length > 36 &&
      data.subarray(0, 4).equals(DCB_MAGIC) &&
      data.subarray(4, 36).equals(digest) &&
      decodeEquals(zlib.brotliDecompressSync, data.subarray(36), dictionary, input);
    return {
      async encode(input) {
        const data = await brotliCompress(input, dictionary);
        const framed = Buffer.concat([DCB_MAGIC, digest, data]);
        if (!verify(framed, input)) {
          throw new Error("Raw Brotli dictionary verification failed.");
        }
        return framed;
      },
      verify,
    };
  }
  if (typeof zlib.zstdCompress !== "function" || typeof zlib.zstdDecompressSync !== "function") {
    onUnsupported("The installed node:zlib lacks Zstandard support; skipping dcz variants.");
    return;
  }
  if (dictionary.length * 1.25 > 128 * 1024 * 1024) {
    onUnsupported("The dictionary exceeds the RFC 9842 dcz window limit; skipping dcz variants.");
    return;
  }
  const verify = (data: Buffer, input: Buffer) =>
    data.length > 40 &&
    data.subarray(0, 8).equals(DCZ_MAGIC) &&
    data.subarray(8, 40).equals(digest) &&
    decodeEquals(zlib.zstdDecompressSync, data.subarray(40), dictionary, input);
  return {
    async encode(input) {
      const data = await zstdCompress(input, dictionary);
      const framed = Buffer.concat([DCZ_MAGIC, digest, data]);
      if (!verify(framed, input)) {
        throw new Error("Raw Zstandard dictionary verification failed.");
      }
      return framed;
    },
    verify,
  };
}

let rawBrotliSupport: Promise<boolean> | undefined;

async function supportsRawBrotliDictionary(): Promise<boolean> {
  rawBrotliSupport ??= probeRawBrotliDictionary();
  return rawBrotliSupport;
}

async function probeRawBrotliDictionary(): Promise<boolean> {
  const dictionary = Buffer.from("Nitro raw Brotli dictionary capability probe.".repeat(256));
  const input = Buffer.concat([dictionary, Buffer.from("version: 1")]);
  try {
    const encoded = await brotliCompress(input, dictionary);
    try {
      zlib.brotliDecompressSync(encoded);
      return false;
    } catch {}
    return zlib.brotliDecompressSync(encoded, { dictionary } as zlib.BrotliOptions).equals(input);
  } catch {
    return false;
  }
}

function brotliCompress(input: Buffer, dictionary: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    zlib.brotliCompress(
      input,
      {
        dictionary,
        params: {
          [zlib.constants.BROTLI_PARAM_QUALITY]: 10,
          [zlib.constants.BROTLI_PARAM_LGWIN]: 24,
        },
      } as zlib.BrotliOptions,
      (error, result) => (error ? reject(error) : resolve(result))
    );
  });
}

function zstdCompress(input: Buffer, dictionary: Buffer): Promise<Buffer> {
  const windowLog = Math.min(27, Math.max(23, Math.ceil(Math.log2(dictionary.length * 1.25))));
  return new Promise((resolve, reject) => {
    zlib.zstdCompress(
      input,
      {
        dictionary,
        params: {
          [zlib.constants.ZSTD_c_windowLog]: windowLog,
          [zlib.constants.ZSTD_c_dictIDFlag]: 0,
        },
      },
      (error, result) => (error ? reject(error) : resolve(result))
    );
  });
}

function decodeEquals(
  decode: (data: Buffer, options: any) => Buffer,
  data: Buffer,
  dictionary: Buffer,
  input: Buffer
): boolean {
  try {
    return decode(data, { dictionary }).equals(input);
  } catch {
    return false;
  }
}
