import { decode, joinURL } from "ufo";

export function publicAssetId(baseURL: string, file: string): string {
  return joinURL(
    baseURL,
    file.replace(/(?:%[\da-f]{2})+/gi, (escapes) => decode(escapes))
  );
}
