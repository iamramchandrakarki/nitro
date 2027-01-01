import type {
  Nitro,
  NitroRouteTarget,
  NitroRouteTargetBuild,
  NitroRouteTargetBuilds,
} from "nitro/types";
import { resolve } from "pathe";
import { createRouteTargetNitro } from "../../build/route-targets.ts";
import { writeFile } from "../../utils/fs.ts";
import { generateBuildConfig } from "./build-config.ts";
import { getVercelFunctionName, getVercelTargetRoutes } from "./route-target-routes.ts";

/** @internal Owns secondary Vercel contexts and their final deployment metadata. */
export async function prepareVercelRouteTargets(opts: {
  nitro: Nitro;
  targets: string[];
  routeTargets?: Record<string, NitroRouteTarget>;
}): Promise<NitroRouteTargetBuilds> {
  const { nitro } = opts;
  const routeTargets = opts.routeTargets || nitro.options.experimental.routeTargets!;
  const targets = new Map<string, NitroRouteTargetBuild>();
  try {
    for (const target of opts.targets) {
      const declaration = routeTargets[target]!;
      const functionName = getVercelFunctionName(target);
      const targetNitro = await createRouteTargetNitro(nitro, {
        _routeTarget: target,
        entry: nitro.options.entry.replace(/\.node$/, ".web"),
        node: false,
        experimental: { ...nitro.options._config.experimental, routeTargets },
        vercel: {
          ...nitro.options._config.vercel,
          entryFormat: "web",
          functions: { ...nitro.options._config.vercel?.functions, runtime: "edge" },
        },
        output: {
          dir: nitro.options.output.dir,
          serverDir: resolve(nitro.options.output.dir, "functions", `${functionName}.func`),
          publicDir: nitro.options.output.publicDir,
        },
      });
      targetNitro.logger = nitro.logger;
      targets.set(target, { nitro: targetNitro });
    }
  } catch (error) {
    await Promise.all([...targets.values()].map(({ nitro }) => nitro.close()));
    throw error;
  }
  return {
    targets,
    finalize: async () => {
      for (const [target, targetBuild] of targets) {
        if (!targetBuild.buildInfo?.serverEntry) {
          throw new Error(`Route target \`${target}\` did not produce a server build.`);
        }
        await writeFile(
          resolve(targetBuild.nitro.options.output.serverDir, ".vc-config.json"),
          JSON.stringify({
            runtime: "edge",
            handler: "index.mjs",
            entrypoint: "index.mjs",
            launcherType: "Nodejs",
          })
        );
      }
      const targetRoutes = getVercelTargetRoutes(
        [...targets.keys()].map((target) => [target, routeTargets[target]!]),
        nitro.options.baseURL
      );
      await writeFile(
        resolve(nitro.options.output.dir, "config.json"),
        JSON.stringify(generateBuildConfig(nitro, undefined, targetRoutes), null, 2)
      );
    },
  };
}
