import { mkdir, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { join, resolve } from "pathe";
import { afterEach, describe, expect, it } from "vitest";
import { createNitro } from "../../src/nitro.ts";
import { build } from "../../src/build/build.ts";
import { prepare } from "../../src/build/prepare.ts";
import { copyPublicAssets } from "../../src/build/assets.ts";
import type { VercelBuildConfigV3, VercelBuildRoute } from "../../src/presets/vercel/types.ts";
const cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  await Promise.all(cleanup.splice(0).map((dispose) => dispose()));
});

describe("Vercel multi-target production builds", () => {
  it.each(["rollup", "rolldown"] as const)(
    "emits separate functions with %s",
    async (builder) => {
      const { nitro, rootDir, closeCalls } = await createFixture(builder, true);
      await prepare(nitro);
      await copyPublicAssets(nitro);
      await build(nitro);
      expect(closeCalls).toEqual(["edge"]);

      const config = await readConfig(rootDir);
      const targetedRoutes = getTargetRoutes(config, "/__edge");
      expect(targetedRoutes.map((route) => route.dest)).toEqual(["/__edge", "/__edge", "/__edge"]);
      for (const path of ["/edge", "/resource/42", "/articles/one/two"]) {
        expect(
          targetedRoutes.filter((route) => new RegExp(route.src).test(path)),
          path
        ).toHaveLength(1);
      }
      expect(targetedRoutes.some((route) => new RegExp(route.src).test("/node"))).toBe(false);
      expect(getTargetRoutes(config, "/__server")).toHaveLength(1);

      const primarySource = await readBundleSource(
        join(rootDir, ".vercel/output/functions/__server.func")
      );
      const edgeSource = await readBundleSource(
        join(rootDir, ".vercel/output/functions/__edge.func")
      );
      expect(primarySource).toContain("edge-only");
      expect(primarySource).toContain("node-only");
      expect(edgeSource).toContain("edge-only");
      expect(edgeSource).not.toContain("node-only");

      for (const [functionName, path, expected] of [
        ["__edge", "/edge", "edge-only"],
        ["__edge", "/resource/42", "resource:42"],
        ["__edge", "/articles/one/two", "article:one/two"],
        ["__edge", "/unmatched", "fallback:none"],
        ["__server", "/node", "node-only"],
        ["__server", "/unmatched", "fallback:none"],
      ] as const) {
        const { default: server } = await import(
          join(rootDir, `.vercel/output/functions/${functionName}.func/index.mjs`)
        );
        const response = await server.fetch(new Request(`http://localhost${path}`));
        expect(response.status).toBe(200);
        const body = await response.text();
        expect(body).toContain("global-middleware");
        expect(body).toContain(expected);
      }
      expect(nitro._routeTargets?.targets.size).toBe(1);
      expect(
        JSON.parse(await readFile(join(rootDir, ".vercel/output/nitro.json"), "utf8"))
      ).toMatchObject({
        preset: "vercel",
      });
      expect(await readFile(join(rootDir, ".vercel/output/static/fixture.txt"), "utf8")).toBe(
        "shared-public-asset"
      );
      await expect(
        readFile(join(rootDir, ".vercel/output/functions/__edge.func/nitro.json"), "utf8")
      ).rejects.toThrow();
    },
    120_000
  );

  it("closes prepared targets once when a later target fails to initialize", async () => {
    const { nitro, closeCalls } = await createFixture("rollup", true);
    nitro.options.experimental.routeTargets!["invalid/segment"] = {
      runtime: "edge",
      routes: ["/other"],
    };
    await expect(build(nitro)).rejects.toThrow("Invalid route target name");
    await nitro.close();
    await nitro.close();
    expect(closeCalls).toEqual(["edge"]);
  });

  it("keeps the default single-function Vercel build unchanged", async () => {
    const { nitro, rootDir } = await createFixture("rollup", false);
    await prepare(nitro);
    await copyPublicAssets(nitro);
    const buildInfo = await build(nitro);
    expect(buildInfo!.serverEntry).toBe("functions/__server.func/index.mjs");
    expect(JSON.parse(await readFile(join(rootDir, ".vercel/output/nitro.json"), "utf8"))).toEqual(
      JSON.parse(JSON.stringify(buildInfo))
    );
    expect(nitro._routeTargets).toBeUndefined();
    const config = await readConfig(rootDir);
    expect(getTargetRoutes(config, "/__edge")).toHaveLength(0);
  }, 120_000);
});

async function createFixture(builder: "rollup" | "rolldown", multiTarget: boolean) {
  const closeCalls: string[] = [];
  await mkdir(resolve(".tmp"), { recursive: true });
  const rootDir = await mkdtemp(resolve(".tmp", "route-targets-"));
  const files = {
    "public/fixture.txt": "shared-public-asset",
    "server/routes/edge.ts": `import { defineEventHandler } from "nitro/h3"; export default defineEventHandler((event) => event.context.middleware + "edge-only");`,
    "server/routes/node.ts": `import { defineEventHandler } from "nitro/h3"; export default defineEventHandler((event) => event.context.middleware + "node-only");`,
    "server/routes/resource/[id].get.ts": `import { defineEventHandler, getRouterParam } from "nitro/h3"; export default defineEventHandler((event) => event.context.middleware + "resource:" + getRouterParam(event, "id"));`,
    "server/routes/articles/[...slug].get.ts": `import { defineEventHandler, getRouterParam } from "nitro/h3"; export default defineEventHandler((event) => event.context.middleware + "article:" + getRouterParam(event, "slug"));`,
    "server/routes/[...fallback].ts": `import { defineEventHandler } from "nitro/h3"; export default defineEventHandler((event) => event.context.middleware + "fallback:none");`,
    "server/middleware/global.ts": `import { defineEventHandler } from "nitro/h3"; export default defineEventHandler((event) => { event.context.middleware = "global-middleware:"; });`,
  };
  await Promise.all(
    Object.entries(files).map(async ([file, content]) => {
      const path = join(rootDir, file);
      await mkdir(join(path, ".."), { recursive: true });
      await import("node:fs/promises").then(({ writeFile }) => writeFile(path, content));
    })
  );
  const nitro = await createNitro({
    rootDir,
    serverDir: "server",
    publicAssets: [{ dir: join(rootDir, "public"), baseURL: "/" }],
    preset: "vercel",
    builder,
    serveStatic: false,
    experimental: {
      ...(multiTarget
        ? {
            routeTargets: {
              edge: { runtime: "edge", routes: ["/edge", "/resource/:id", "/articles/**"] },
            },
          }
        : {}),
    },
    output: { dir: join(rootDir, ".vercel/output") },
    vercel: { functions: { regions: ["dev1"] } },
    modules: [
      (target) => {
        const routeTarget = target.options._routeTarget;
        if (routeTarget) {
          target.hooks.hook("close", () => {
            closeCalls.push(routeTarget);
          });
        }
      },
    ],
  });
  nitro.options.compatibilityDate = { default: "2025-07-15" };
  cleanup.push(
    () => nitro.close(),
    () => rm(rootDir, { recursive: true, force: true })
  );
  return { nitro, rootDir, closeCalls };
}

async function readBundleSource(dir: string): Promise<string> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  return (
    await Promise.all(
      entries
        .filter((entry) => entry.isFile() && entry.name.endsWith(".mjs"))
        .sort((a, b) => a.parentPath.localeCompare(b.parentPath) || a.name.localeCompare(b.name))
        .map((entry) => readFile(join(entry.parentPath, entry.name), "utf8"))
    )
  ).join("\n");
}

function getTargetRoutes(config: VercelBuildConfigV3, destination: string) {
  return (config.routes || []).filter(
    (route): route is VercelBuildRoute => "dest" in route && route.dest === destination
  );
}

function readConfig(rootDir: string): Promise<VercelBuildConfigV3> {
  return readFile(join(rootDir, ".vercel/output/config.json"), "utf8").then(JSON.parse);
}
