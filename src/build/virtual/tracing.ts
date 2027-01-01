import type { Nitro } from "nitro/types";
import { missingDepError, resolveDep } from "../../utils/dep.ts";

export default function tracing(nitro: Nitro) {
  return {
    id: "#nitro/virtual/tracing",
    template: async () => {
      const { srvx, h3 } = nitro.options.tracingChannel || {};
      const imports: string[] = [];
      const setup: string[] = [];

      if (srvx) {
        imports.push(`import { tracingPlugin as srvxTracing } from "srvx/tracing";`);
      }
      if (h3) {
        imports.push(`import { tracingPlugin as h3Tracing } from "h3/tracing";`);
        setup.push(`  h3Tracing()(nitroApp.h3);`);
      }

      if (nitro.options.tracing?.exporter === "@opentelemetry/api") {
        const depOptions = {
          id: "@opentelemetry/api" as const,
          dir: nitro.options.rootDir,
          projectOnly: true,
          deps: nitro.options.deps,
        };
        const apiPath = resolveDep(depOptions.id, depOptions);
        if (!apiPath) throw missingDepError(depOptions);
        imports.push(
          `import * as openTelemetry from "@opentelemetry/api";`,
          `import { installOpenTelemetryTracing } from "#nitro/runtime/telemetry/opentelemetry-plugin";`
        );
        setup.push(
          `  { const dispose = installOpenTelemetryTracing(nitroApp, openTelemetry);`,
          `    nitroApp.hooks.hook("dev:reload", dispose); }`
        );
      }

      return [
        ...imports,
        `export const tracingSrvxPlugins = [${srvx ? "srvxTracing()" : ""}];`,
        `export default function tracing(nitroApp) {`,
        ...setup,
        `};`,
      ].join("\n");
    },
  };
}
