import type { Nitro, NitroEventHandler, NitroRouteTarget } from "nitro/types";
import type { PluginContext } from "rollup";
import { resolve } from "pathe";
import { afterEach, describe, expect, it, vi } from "vitest";
import { routeConfig } from "../../src/build/route-config.ts";
import { prepareRouteTargets } from "../../src/build/route-targets.ts";

vi.mock("../../src/build/route-targets.ts", () => ({
  prepareRouteTargets: vi.fn().mockResolvedValue(undefined),
}));

afterEach(() => {
  vi.mocked(prepareRouteTargets).mockClear();
  delete (globalThis as Record<string, unknown>).__routeConfigExecuted;
});

describe("route runtime config transform", () => {
  it("opts in only top-level static edge exports without changing code or user config", async () => {
    const config: Record<string, NitroRouteTarget> = {};
    const { transform, finish } = createTransform({ config });
    const code = `export const config = { runtime: "edge" };
      export default function handler() { const config = { runtime: "nodejs" }; return config; }`;
    expect(await transform(code)).toBeNull();
    expect(await finish()).toBeUndefined();
    expect(vi.mocked(prepareRouteTargets).mock.calls[0]![1]).toEqual({
      edge: { runtime: "edge", routes: ["/edge"] },
    });
    expect(config).toEqual({});
  });

  it.each([
    'export const config = { runtime: "nodejs" };',
    'export const config = { nested: { runtime: "edge" } };',
    'const config = { runtime: "edge" }; export default () => ({ config });',
    'export default () => { const config = { runtime: "edge" }; return config; };',
    "export const text = \"export const config = { runtime: 'edge' }\";",
  ])("keeps default and non-route declarations on the primary function", async (code) => {
    const { transform } = createTransform();
    expect(await transform(code)).toBeNull();
    expect(prepareRouteTargets).not.toHaveBeenCalled();
  });

  it("warns and ignores dynamic runtime syntax without executing it", async () => {
    const { transform, warnings } = createTransform({ withWarnings: true });
    const code = `export const config = { runtime: (globalThis.__routeConfigExecuted = true, "edge") };
      throw new Error("Route code must not be executed");`;
    expect(await transform(code)).toBeNull();
    expect((globalThis as Record<string, unknown>).__routeConfigExecuted).toBeUndefined();
    expect(warnings).toEqual([
      expect.stringContaining("Ignoring unsupported route runtime config"),
    ]);
    expect(prepareRouteTargets).not.toHaveBeenCalled();
  });

  it("supports static literal keys and TypeScript assertions", async () => {
    const { transform, finish } = createTransform();
    await transform(
      'export const config = { ["runtime"]: "edge" as const } satisfies { runtime: string };'
    );
    await finish();
    expect(vi.mocked(prepareRouteTargets).mock.calls[0]![1]).toEqual({
      edge: { runtime: "edge", routes: ["/edge"] },
    });
  });

  it("reuses matching manual targets and rejects mixed runtimes on overlapping routes", async () => {
    const manual = createTransform({
      config: { custom: { runtime: "edge", routes: ["/edge"] } },
    });
    await manual.transform('export const config = { runtime: "edge" };');
    await manual.finish();
    expect(prepareRouteTargets).not.toHaveBeenCalled();

    const handlers: NitroEventHandler[] = [
      { route: "/edge", method: "GET", handler: resolve("get.ts") },
      { route: "/edge", method: "POST", handler: resolve("post.ts") },
    ];
    const conflict = createTransform({ handlers });
    await conflict.transform('export const config = { runtime: "edge" };', "get.ts");
    await expect(
      conflict.transform('export const config = { runtime: "nodejs" };', "post.ts")
    ).rejects.toThrow("different runtimes");
  });

  it("allows matching methods and manual fallback handlers on the same target", async () => {
    const handlers: NitroEventHandler[] = [
      { route: "/edge", method: "GET", handler: resolve("get.ts") },
      { route: "/edge", method: "POST", handler: resolve("post.ts") },
      { route: "/**", handler: resolve("fallback.ts") },
    ];
    const { transform, finish } = createTransform({
      handlers,
      config: { edge: { runtime: "edge", routes: ["/**"] } },
    });
    await transform('export const config = { runtime: "edge" };', "get.ts");
    await transform('export const config = { runtime: "edge" };', "post.ts");
    await finish();
    expect(prepareRouteTargets).not.toHaveBeenCalled();
  });
});

function createTransform(
  options: {
    config?: Record<string, NitroRouteTarget>;
    handlers?: NitroEventHandler[];
    withWarnings?: boolean;
  } = {}
) {
  const handlers = options.handlers || [{ route: "/edge", handler: resolve("route.ts") }];
  const nitro = {
    options: {
      baseURL: "/",
      preset: "vercel",
      experimental: { routeTargets: options.config },
    },
    routing: {
      routes: { routes: handlers.map((data) => ({ data })) },
      webSocketRoutes: { routes: [] },
    },
  } as unknown as Nitro;
  const plugin = routeConfig(nitro)[0]!;
  const hook = plugin.transform as unknown as {
    handler(this: PluginContext, code: string, id: string): Promise<null>;
  };
  const finishHook = plugin.buildEnd as unknown as (this: PluginContext) => Promise<void>;
  const warnings: string[] = [];
  const context = {
    warn(message: string) {
      if (options.withWarnings) {
        warnings.push(message);
      } else {
        expect.fail(message);
      }
    },
  } as unknown as PluginContext;
  return {
    warnings,
    finish: () => finishHook.call(context),
    async transform(code: string, file = "route.ts") {
      return hook.handler.call(context, code, resolve(file));
    },
  };
}
