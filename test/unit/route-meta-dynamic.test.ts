import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Nitro } from "nitro/types";
import { routeMeta } from "../../src/build/plugins/route-meta.ts";

const { evaluateRouteMeta } = vi.hoisted(() => ({
  evaluateRouteMeta: vi.fn(),
}));

vi.mock("../../src/build/plugins/_route-meta-evaluate.ts", () => ({ evaluateRouteMeta }));

async function transformMeta(dynamic: boolean | undefined, sync = false) {
  const nitro = {
    options: { rootDir: process.cwd(), experimental: { dynamicRouteMeta: dynamic } },
    logger: { warn: vi.fn() },
  } as unknown as Nitro;
  const plugin = await routeMeta(nitro, { sync });
  const warnings: unknown[] = [];
  const context = {
    error(message: string) {
      throw new Error(message);
    },
    warn(warning: unknown) {
      warnings.push(warning);
    },
  };
  return {
    nitro,
    warnings,
    transform: (code = "defineRouteMeta(meta)") =>
      (plugin.transform.handler as Function).call(
        context,
        code,
        "\0nitro:route-meta:/app/route.ts?meta"
      ),
  };
}

describe("optional dynamic route metadata evaluation", () => {
  beforeEach(() => {
    evaluateRouteMeta.mockReset();
  });

  it("keeps structured literals synchronous without calling the evaluator", async () => {
    const { transform } = await transformMeta(true);
    expect(
      transform(`defineRouteMeta({
        name: "example",
        flags: [true, false, null],
        nested: { count: 1.5 },
      })`)
    ).toEqual({
      code: 'export default {"name":"example","flags":[true,false,null],"nested":{"count":1.5}};',
      map: null,
      moduleType: "js",
    });
    expect(evaluateRouteMeta).not.toHaveBeenCalled();
  });

  it("warns and returns empty metadata without calling the evaluator by default", async () => {
    const { nitro, transform } = await transformMeta(undefined);
    expect(transform()).toEqual({
      code: "export default {};",
      map: null,
      moduleType: "js",
    });
    expect(evaluateRouteMeta).not.toHaveBeenCalled();
    expect(nitro.logger.warn).toHaveBeenCalledWith(
      expect.stringMatching(/route\.ts.*defineRouteMeta.*dynamicRouteMeta/i)
    );
  });

  it("evaluates dynamic metadata only when explicitly enabled", async () => {
    evaluateRouteMeta.mockResolvedValueOnce({ evaluated: true });
    const { transform } = await transformMeta(true);
    await expect(transform()).resolves.toEqual({
      code: 'export default {"evaluated":true};',
      map: null,
      moduleType: "js",
    });
    expect(evaluateRouteMeta).toHaveBeenCalledOnce();
  });

  it("warns and returns empty metadata when opted-in evaluation fails", async () => {
    evaluateRouteMeta.mockRejectedValueOnce(new Error("evaluation failed"));
    const { nitro, transform } = await transformMeta(true);
    await expect(transform()).resolves.toEqual({
      code: "export default {};",
      map: null,
      moduleType: "js",
    });
    expect(evaluateRouteMeta).toHaveBeenCalledOnce();
    expect(nitro.logger.warn).toHaveBeenCalledWith(expect.stringMatching(/evaluation failed/));
  });

  it("warns and returns empty metadata in the synchronous self-runner", async () => {
    const { nitro, transform } = await transformMeta(true, true);
    expect(transform("defineRouteMeta({ ...meta })")).toEqual({
      code: "export default {};",
      map: null,
      moduleType: "js",
    });
    expect(evaluateRouteMeta).not.toHaveBeenCalled();
    expect(nitro.logger.warn).toHaveBeenCalledWith(
      expect.stringMatching(/synchronous self-runner/)
    );
  });
});
