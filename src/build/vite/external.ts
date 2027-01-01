import type { Plugin as VitePlugin } from "vite";
import type { NitroPluginContext, NitroVitePluginAPI } from "./types.ts";

export async function waitExternalEnvironmentBuilds(ctx: NitroPluginContext): Promise<void> {
  const builds = [...ctx._externalBuilds.values()];
  try {
    await Promise.all(builds);
  } finally {
    ctx._externalBuilds.clear();
  }
}

export function externalBuildRegistration(ctx: NitroPluginContext): VitePlugin {
  return {
    name: "nitro:external-build-registration",
    apply: "build",
    buildApp: {
      order: "pre",
      async handler(builder) {
        ctx._builder = builder;
      },
    },
  };
}

export const registerExternalEnvironmentBuild: NitroVitePluginAPI["registerExternalEnvironmentBuild"] =
  (environment, build) => {
    const api = environment.config.plugins.find((plugin) => plugin.name === "nitro")?.api as
      | NitroVitePluginAPI
      | undefined;
    if (!api?.registerExternalEnvironmentBuild) {
      throw new Error(
        "The Nitro plugin API is unavailable for this Vite environment. Ensure `nitro()` is included in the Vite configuration."
      );
    }
    return api.registerExternalEnvironmentBuild(environment, build);
  };

export function registerExternalEnvironmentBuildInContext(
  ctx: NitroPluginContext,
  environment: Parameters<NitroVitePluginAPI["registerExternalEnvironmentBuild"]>[0],
  build: Parameters<NitroVitePluginAPI["registerExternalEnvironmentBuild"]>[1]
): ReturnType<NitroVitePluginAPI["registerExternalEnvironmentBuild"]> {
  const name = environment.name;
  const builder = ctx._builder;
  if (ctx._externalBuilds.has(name)) {
    throw new Error(
      `External Vite environment "${name}" is already registered. Register each environment once per root build.`
    );
  }
  if (!builder) {
    throw new Error(
      `External Vite environment "${name}" must be registered from a root Vite buildApp hook.`
    );
  }
  if (builder.environments[name] !== environment) {
    throw new Error(
      `External Vite environment "${name}" does not belong to the builder passed to the root buildApp hook.`
    );
  }

  const registeredEnvironment = Object.create(environment, {
    isBuilt: { value: true, enumerable: false },
  }) as typeof environment;
  builder.environments[name] = registeredEnvironment;

  const done = Promise.resolve(build).then(() => {});
  done.catch(() => {});
  ctx._externalBuilds.set(name, done);
  return { environment: registeredEnvironment, done };
}
