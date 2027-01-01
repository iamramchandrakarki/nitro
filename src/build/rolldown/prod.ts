import type { Nitro } from "nitro/types";
import type { OutputOptions, RolldownOptions } from "rolldown";
import { formatCompatibilityDate } from "compatx";
import { scanHandlers } from "../../scan.ts";
import { compressPublicAssets } from "../../utils/compress.ts";
import type { RolldownOutput } from "rolldown";
import { finalizeProductionBuild } from "../prod.ts";

export async function buildProduction(
  nitro: Nitro,
  config: RolldownOptions,
  rolldown: typeof import("rolldown")
) {
  const buildStartTime = Date.now();

  await scanHandlers(nitro);

  if (nitro.options.compressPublicAssets && !nitro.options._routeTarget) {
    await compressPublicAssets(nitro);
  }

  let output: RolldownOutput | undefined;
  if (!nitro.options.static) {
    nitro.logger.info(
      `Building server (builder: \`rolldown\`, preset: \`${nitro.options.preset}\`, compatibility date: \`${formatCompatibilityDate(nitro.options.compatibilityDate)}\`)`
    );
    const build = await rolldown.rolldown(config);
    output = (await build.write(config.output as OutputOptions)) as RolldownOutput;
  }

  return finalizeProductionBuild(nitro, {
    output,
    startTime: buildStartTime,
    hints: { rewriteDeployPaths: true },
  });
}
