import { klona } from "klona/full";
import type { NitroOptions, NitroRuntimeConfig, NitroRuntimeConfigSchema } from "nitro/types";
import type { StandardSchemaIssue } from "../../types/_standard-schema.ts";
import { expandEnv } from "../../runtime/internal/env-expansion.ts";
import { applyEnv } from "../../runtime/internal/runtime-config.ts";

export function validateRuntimeConfig(
  runtimeConfig: NitroRuntimeConfig,
  schema: NitroRuntimeConfigSchema | undefined,
  env: Record<string, string | undefined>
) {
  if (schema === undefined) {
    return;
  }
  if (
    !schema ||
    schema["~standard"]?.version !== 1 ||
    typeof schema["~standard"].vendor !== "string" ||
    typeof schema["~standard"].validate !== "function"
  ) {
    throw new TypeError("`runtimeConfigSchema` must be a Standard Schema.");
  }

  const config = klona(runtimeConfig);
  applyEnv(config, {
    prefix: "NITRO_",
    altPrefix: config.nitro?.envPrefix ?? env.NITRO_ENV_PREFIX ?? "_",
  });
  const { nitro: _, ...userConfig } = config;
  Object.assign(config, expandEnv(userConfig, "runtime config"));

  const result = schema["~standard"].validate(config);
  if (result && typeof (result as Promise<unknown>).then === "function") {
    throw new TypeError("`runtimeConfigSchema` validation must be synchronous.");
  }
  if (!result || typeof result !== "object") {
    throw new TypeError("`runtimeConfigSchema` must return a Standard Schema result.");
  }
  if ("issues" in result && result.issues?.length) {
    throw new Error(
      `Invalid runtime config (${schema["~standard"].vendor}):\n${result.issues
        .map((issue) => `  - ${formatIssue(issue)}`)
        .join("\n")}`
    );
  }
}

function formatIssue(issue: StandardSchemaIssue) {
  const path = (issue.path || []).map((segment) =>
    String(typeof segment === "object" && segment !== null ? segment.key : segment)
  );
  return `\`runtimeConfig${path.map((key) => `.${key}`).join("")}\`: ${
    issue.message || "Invalid value."
  }`;
}

/**
 * Runtime serialization only includes `runtimeConfig`. Keep schemas on resolved options and
 * their c12 sources so subsequent resolutions and watch reloads can validate again.
 */
export function omitRuntimeConfigSchema(_options: NitroOptions) {}
