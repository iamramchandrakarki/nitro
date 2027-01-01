import type { Nitro } from "nitro/types";
import { relative } from "pathe";
import { generateFSTree } from "../utils/fs-tree.ts";
import { writeBuildInfo } from "./info.ts";

type BuildHintsOptions = {
  frameworkCommands?: boolean;
  rewriteDeployPaths?: boolean;
};

export async function finalizeProductionBuild(
  nitro: Nitro,
  opts: {
    output: Parameters<typeof writeBuildInfo>[1];
    startTime: number;
    hints?: BuildHintsOptions;
  }
) {
  const buildInfo = await writeBuildInfo(nitro, opts.output);
  if (typeof nitro.options._routeTarget === "string") {
    await nitro.hooks.callHook("compiled", nitro);
    return buildInfo;
  }
  if (!nitro.options.static) {
    if (nitro.options.logging.buildSuccess) {
      nitro.logger.success(`Server built in ${Date.now() - opts.startTime}ms`);
    }
    if (nitro.options.logLevel > 1) {
      process.stdout.write(
        (await generateFSTree(nitro.options.output.serverDir, {
          compressedSizes: nitro.options.logging.compressedSizes,
        })) || ""
      );
    }
  }
  await nitro.hooks.callHook("compiled", nitro);
  showBuildHints(nitro, opts.hints);
  return buildInfo;
}

export function showBuildHints(nitro: Nitro, opts: BuildHintsOptions = {}) {
  const rOutput = opts.rewriteDeployPaths
    ? relative(process.cwd(), nitro.options.output.dir)
    : undefined;
  const previewCommand =
    (opts.frameworkCommands !== false && nitro.options.framework.previewCommand) ||
    "npx nitro preview";
  nitro.logger.success(`You can preview this build using \`${previewCommand}\``);
  if (nitro.options.commands.deploy) {
    const deployCommand =
      (opts.frameworkCommands !== false && nitro.options.framework.deployCommand) ||
      "npx nitro deploy --prebuilt";
    const hint = `You can deploy this build using \`${deployCommand}\``;
    nitro.logger.success(
      opts.rewriteDeployPaths ? hint.replace(/([\s:])\.\/(\S*)/g, `$1${rOutput}/$2`) : hint
    );
  }
}
