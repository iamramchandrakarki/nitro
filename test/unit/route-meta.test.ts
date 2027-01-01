import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "pathe";
import type { Nitro } from "nitro/types";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createNitro } from "../../src/nitro.ts";
import { routeMeta } from "../../src/build/plugins/route-meta.ts";

describe("dynamic route metadata evaluation", () => {
  let rootDir: string;
  let nitro: Nitro;

  afterEach(async () => {
    await nitro?.close();
    if (rootDir) {
      await rm(rootDir, { force: true, recursive: true });
    }
  });

  async function extract(
    routeCode: string,
    imports: Record<string, string> = {},
    warnings: string[] = []
  ) {
    rootDir = await mkdtemp(join(tmpdir(), "nitro-route-meta-"));
    await mkdir(join(rootDir, "server/routes"), { recursive: true });
    await writeFile(join(rootDir, "server/routes/test.ts"), routeCode);
    await Promise.all(
      Object.entries(imports).map(([name, code]) => writeFile(join(rootDir, name), code))
    );
    nitro = await createNitro({
      rootDir,
      builder: "rolldown",
      preset: "node-server",
      experimental: { dynamicRouteMeta: true },
    });
    const plugin = await routeMeta(nitro);
    const routePath = join(rootDir, "server/routes/test.ts");
    vi.spyOn(nitro.logger, "warn").mockImplementation((message) => {
      warnings.push(String(message));
    });
    const result = await (plugin.transform.handler as Function).call(
      { warn: () => {}, error: (error: Error) => Promise.reject(error) },
      await readFile(routePath, "utf8"),
      `\0nitro:route-meta:${routePath}`
    );
    return JSON.parse(result.code.slice("export default ".length, -1));
  }

  it("evaluates imported factories without executing route or module side effects", async () => {
    await expect(
      extract(
        `
          import { defineRouteMeta } from "nitro/runtime";
          import { makeOpenAPI } from "../../schema.ts";
          defineRouteMeta({ openAPI: makeOpenAPI("imported") });
          process.exit(1);
          export default () => process.exit(1);
        `,
        {
          "schema.ts": `
            const prefix = "Imported";
            export function makeOpenAPI(tag: string) {
              return { tags: [tag], description: prefix };
            }
            process.exit(1);
          `,
        }
      )
    ).resolves.toEqual({ openAPI: { description: "Imported", tags: ["imported"] } });
  });

  it("resolves outer constants used by local factories", async () => {
    await expect(
      extract(`
        import { defineRouteMeta } from "nitro/runtime";
        const outer = "from outer";
        function makeOpenAPI(tag: string) {
          const description = outer;
          return { description, tags: [tag] };
        }
        defineRouteMeta({ openAPI: makeOpenAPI("local") });
        export default () => ({});
      `)
    ).resolves.toEqual({ openAPI: { description: "from outer", tags: ["local"] } });
  });

  it("serializes primitive values in nested plain objects and arrays", async () => {
    await expect(
      extract(`
        import { defineRouteMeta } from "nitro/runtime";
        defineRouteMeta((() => ({
          openAPI: {
            description: "value",
            "x-values": [true, false, null, 1.5, { nested: "object" }],
          },
        }))());
        export default () => ({});
      `)
    ).resolves.toEqual({
      openAPI: {
        description: "value",
        "x-values": [true, false, null, 1.5, { nested: "object" }],
      },
    });
  });

  it.each(["null", "[]", '"primitive"', "1"])(
    "warns and uses empty metadata when evaluation returns %s",
    async (expression) => {
      const warnings: string[] = [];
      await expect(
        extract(
          `
            import { defineRouteMeta } from "nitro/runtime";
            defineRouteMeta((() => ${expression})());
            export default () => ({});
          `,
          {},
          warnings
        )
      ).resolves.toEqual({});
      expect(warnings.join("\n")).toMatch(/must evaluate to an object/);
    }
  );

  it.each([
    ["function", "() => ({})"],
    ["bigint", "1n"],
    ["undefined", "undefined"],
    ["Node process access", "process.version"],
    ["network access", 'fetch("https://example.com")'],
    ["a class instance", "new Date()"],
    ["a circular object", "(() => { const value = {}; value.self = value; return value; })()"],
    ["an accessor", `({ get enabled() { return true; } })`],
    ["a throwing initializer", `(() => { throw new Error("factory failed"); })()`],
  ])("warns and uses empty metadata for %s", async (_name, expression) => {
    const warnings: string[] = [];
    await expect(
      extract(
        `
          import { defineRouteMeta } from "nitro/runtime";
          defineRouteMeta({ openAPI: { "x-invalid": ${expression} } });
          export default () => ({});
        `,
        {},
        warnings
      )
    ).resolves.toEqual({});
    expect(warnings.join("\n")).toMatch(
      /defineRouteMeta|non-serializable|unavailable|not defined|factory failed/i
    );
  });

  it("warns and uses empty metadata for Node built-in imports", async () => {
    const warnings: string[] = [];
    await expect(
      extract(
        `
          import { defineRouteMeta } from "nitro/runtime";
          import { readFileSync } from "node:fs";
          defineRouteMeta({ openAPI: { description: readFileSync("/etc/passwd") } });
          export default () => ({});
        `,
        {},
        warnings
      )
    ).resolves.toEqual({});
    expect(warnings.join("\n")).toMatch(/node:fs.*unavailable|built-in.*unavailable/);
  });
});
