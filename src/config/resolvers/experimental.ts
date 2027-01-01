import type { NitroOptions } from "nitro/types";
import { joinURL, withLeadingSlash, withTrailingSlash } from "ufo";

export function resolveExperimentalOptions(options: NitroOptions) {
  options.experimental.compressionDictionary =
    options.experimental.compressionDictionary?.map((config, index) => {
      if (!config?.source) {
        throw new TypeError(
          `\`experimental.compressionDictionary[${index}].source\` must be a non-empty string.`
        );
      }
      const source = config.source.startsWith("/") ? config.source : `/${config.source}`;
      const baseURL = withTrailingSlash(withLeadingSlash(options.baseURL || "/"));
      return {
        ...config,
        source,
        match: config.match || joinURL(baseURL, "**"),
        glob: config.glob || "**/*",
        encodings: [...(config.encodings || ["dcb", "dcz"])],
      };
    }) || [];
}
