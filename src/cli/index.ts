#!/usr/bin/env node
import * as nodeModule from "node:module";

const cacheStatus = nodeModule.constants?.compileCacheStatus;
const cacheResult = nodeModule.enableCompileCache?.();
const flushCompileCache = nodeModule.flushCompileCache;
if (cacheResult && cacheStatus) {
  if (cacheResult.status === cacheStatus.FAILED) {
    console.warn(
      `Could not enable Nitro CLI compile cache: ${cacheResult.message || "unknown error"}`
    );
  }
  if (
    (cacheResult.status === cacheStatus.ENABLED ||
      cacheResult.status === cacheStatus.ALREADY_ENABLED) &&
    typeof flushCompileCache === "function"
  ) {
    process.once("exit", () => flushCompileCache());
  }
}

const { defineCommand, runMain } = await import("citty");
const { version: nitroVersion } = await import("#nitro/meta");
const { showUsage } = await import("./_usage.ts");

const main = defineCommand({
  meta: {
    name: "nitro",
    description: "Nitro CLI",
    version: nitroVersion,
  },
  subCommands: {
    create: () => import("./commands/create/index.ts").then((r) => r.default),
    dev: () => import("./commands/dev.ts").then((r) => r.default),
    approve: () => import("./commands/approve.ts").then((r) => r.default),
    build: () => import("./commands/build.ts").then((r) => r.default),
    deploy: () => import("./commands/deploy.ts").then((r) => r.default),
    task: () => import("./commands/task/index.ts").then((r) => r.default),
    preview: () => import("./commands/preview.ts").then((r) => r.default),
    serve: () => import("./commands/serve.ts").then((r) => r.default),
    start: () => import("./commands/serve.ts").then((r) => r.default),
    fetch: () => import("./commands/fetch/index.ts").then((r) => r.default),
    curl: () => import("./commands/fetch/index.ts").then((r) => r.default),
    docs: () => import("./commands/docs.ts").then((r) => r.default),
  },
});

await runMain(main, { showUsage });
