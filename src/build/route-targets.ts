import type { Nitro, NitroConfig, NitroRouteTargetBuilds } from "nitro/types";
import { klona } from "klona/full";
import { createNitro } from "../nitro.ts";

const targetBuilds = new WeakMap<Nitro, NitroRouteTargetBuilds>();

/** Prepare secondary production contexts without changing a normal build. @internal */
export async function prepareRouteTargets(
  nitro: Nitro,
  targets = nitro.options.experimental.routeTargets
): Promise<void> {
  if (
    nitro.options._routeTarget ||
    nitro.options.preset === "nitro-prerender" ||
    targetBuilds.has(nitro)
  ) {
    return;
  }
  const targetNames = Object.keys(targets || {});
  if (!targetNames.length) {
    return;
  }
  if (nitro.options.dev || nitro.options.static) {
    throw new Error("Route targets are only supported for production server builds.");
  }
  if (nitro.options.builder !== "rollup" && nitro.options.builder !== "rolldown") {
    throw new Error("Route targets currently require the `rollup` or `rolldown` builder.");
  }
  const { prepareVercelRouteTargets } = await resolveRouteTargetProvider(nitro, targets);
  targetBuilds.set(
    nitro,
    await prepareVercelRouteTargets({ nitro, targets: targetNames, routeTargets: targets })
  );
  nitro.hooks.hookOnce("close", () => discardRouteTargets(nitro));
}

/** Close children when the primary build is discarded. @internal */
export async function discardRouteTargets(nitro: Nitro): Promise<void> {
  const plan = targetBuilds.get(nitro);
  targetBuilds.delete(nitro);
  nitro._routeTargets = plan;
  await Promise.all([...(plan?.targets.values() || [])].map((target) => target.nitro.close()));
}

/** Build secondary contexts once and close every child before returning. @internal */
export async function buildRouteTargets(nitro: Nitro): Promise<void> {
  const plan = targetBuilds.get(nitro);
  if (!plan || nitro.options.dev) {
    return;
  }
  nitro._routeTargets = plan;
  const { build } = await import("./build.ts");
  try {
    for (const [target, targetBuild] of plan.targets) {
      targetBuild.buildInfo = (await build(targetBuild.nitro))!;
      nitro.logger.info(`Built route target \`${target}\`.`);
    }
    await plan.finalize();
  } finally {
    await discardRouteTargets(nitro);
  }
}

async function resolveRouteTargetProvider(
  nitro: Nitro,
  targets = nitro.options.experimental.routeTargets
) {
  if (nitro.options.preset !== "vercel") {
    throw new Error("Route targets currently require the `vercel` preset.");
  }
  for (const [target, config] of Object.entries(targets || {})) {
    if (config.runtime !== "edge") {
      throw new Error(`Route target \`${target}\` must use the \`edge\` runtime.`);
    }
    if (!config.routes.length) {
      throw new Error(`Route target \`${target}\` requires at least one route pattern.`);
    }
  }
  return import("../presets/vercel/route-targets.ts");
}

/** @internal Used by Vercel to create a child from unmodified user configuration. */
export async function createRouteTargetNitro(nitro: Nitro, overrides: NitroConfig) {
  const config = klona(nitro.options._config);
  for (const override of Object.values(overrides)) {
    if (override !== undefined && typeof override === "object" && override !== null) {
      for (const [key, value] of Object.entries(override)) {
        assertSerializable(value, key);
      }
    }
  }
  return createNitro(
    { ...config, ...overrides },
    { c12: { cwd: nitro.options.rootDir }, dotenv: false, watch: false }
  );
}

function assertSerializable(value: unknown, key: string) {
  if (["function", "symbol", "bigint"].includes(typeof value)) {
    throw new TypeError(`Route target build option \`${key}\` must be serializable.`);
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      assertSerializable(item, key);
    }
  }
}
