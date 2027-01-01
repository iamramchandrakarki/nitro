import { join } from "pathe";
import { runtimeDir } from "#nitro/meta";
import type { NitroConfig, NitroOptions } from "nitro/types";
import { importDep, missingDepError, resolveDep } from "../../utils/dep.ts";

/** Whether a preset should install its automatic tracing sink. */
export function shouldUseBuiltinTracingSink(
  options: Pick<NitroConfig, "tracingChannel" | "tracing">
): boolean {
  return !!options.tracingChannel && !options.tracing?.exporter;
}

export async function resolveTracingChannelOptions(options: NitroOptions) {
  const exporter = options.tracing?.exporter;
  if (
    exporter !== undefined &&
    exporter !== false &&
    (typeof exporter !== "string" || !exporter.trim())
  ) {
    throw new Error("`tracing.exporter` must be one module path or `@opentelemetry/api`.");
  }

  if (exporter === "@opentelemetry/api") {
    if (options.node === false) {
      throw new Error(
        '`tracing.exporter: "@opentelemetry/api"` is only supported by Node presets.'
      );
    }
    const depOptions = {
      id: "@opentelemetry/api" as const,
      dir: options.rootDir,
      projectOnly: true,
      deps: options.deps,
    };
    if (!(await importDep(depOptions))) throw missingDepError(depOptions);
  }

  if (!options.tracingChannel && !exporter) return;
  options.tracingChannel = {
    srvx: true,
    h3: true,
    unstorage: true,
    db0: true,
    ...(typeof options.tracingChannel === "object" ? options.tracingChannel : {}),
  };
  options.plugins ??= [];
  options.plugins.push("#nitro/virtual/tracing");

  if (exporter && exporter !== "@opentelemetry/api") {
    const plugin = resolveDep(exporter, {
      dir: options.rootDir,
      projectOnly: true,
      deps: options.deps,
    });
    if (!plugin) {
      throw new Error(
        `Cannot resolve tracing exporter \`${exporter}\` from \`${options.rootDir}\`. Install it or use \`deps.paths\` to provide its location.`
      );
    }
    options.plugins.push(plugin);
  }

  // Built-in console span logger (opt-in). Unshift so it subscribes to the
  // traced channels at startup, before any request is handled.
  if (options.experimental?.tracingLogger) {
    options.plugins.unshift(join(runtimeDir, "internal/telemetry/logger-plugin"));
    // The logger groups spans per request via the `request`/`response` runtime
    // hooks, so ensure those are wired regardless of plugin-count heuristics.
    options.features ??= {};
    options.features.runtimeHooks = true;
  }
}
