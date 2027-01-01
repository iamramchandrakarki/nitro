import { describe, expect, it } from "vitest";
import type { NitroConfig } from "nitro/types";
import { loadOptions } from "../../src/config/loader.ts";

async function resolveDictionary(
  config: NonNullable<NitroConfig["experimental"]>,
  baseURL = "/base/"
) {
  return loadOptions({
    preset: "node-server",
    extends: { baseURL, experimental: config },
  });
}

describe("compression dictionary configuration", () => {
  it.each([
    ["/base/", "/base/**"],
    ["assets/", "/assets/**"],
  ])("keeps inherited source-only configuration with baseURL %s", async (baseURL, match) => {
    const input = { source: "shared.js" };
    const options = await resolveDictionary({ compressionDictionary: [input] }, baseURL);
    expect(options.experimental.compressionDictionary).toEqual([
      {
        source: "/shared.js",
        match,
        glob: "**/*",
        encodings: ["dcb", "dcz"],
      },
    ]);
    expect(input).toEqual({ source: "shared.js" });
  });

  it("preserves explicit target match, glob, and encodings", async () => {
    const options = await resolveDictionary({
      compressionDictionary: [
        {
          source: "/shared.js",
          match: "/assets/*",
          glob: ["app.js", "legacy/*.js"],
          encodings: ["dcz"],
        },
      ],
    });
    expect(options.experimental.compressionDictionary).toEqual([
      {
        source: "/shared.js",
        match: "/assets/*",
        glob: ["app.js", "legacy/*.js"],
        encodings: ["dcz"],
      },
    ]);
  });
});
