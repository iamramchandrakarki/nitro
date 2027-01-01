import type { Nitro } from "nitro/types";
import type { DictionaryEncoding } from "./_dictionary-codecs.ts";

const metadata = new WeakMap<Nitro, DictionaryManifest>();

export interface DictionaryManifest {
  targets: Record<string, { hash: Partial<Record<DictionaryEncoding, string>> }>;
  sources: Record<string, { match: string; hash: string }>;
}

export function setDictionaryMetadata(nitro: Nitro, value: DictionaryManifest) {
  metadata.set(nitro, value);
}

export function getDictionaryMetadata(nitro: Nitro): DictionaryManifest {
  return metadata.get(nitro) || { targets: {}, sources: {} };
}
