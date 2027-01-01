import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, normalize } from "pathe";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Nitro } from "nitro/types";
import { createNitro } from "../../src/nitro.ts";
import { importGlob } from "../../src/build/plugins/import-glob.ts";
import { toImportPath } from "../../src/build/plugins/import-glob-paths.ts";

let rootDir: string;
let importer: string;
let nitro: Nitro;
let transform: (code: string, id?: string) => Promise<{ code: string; map?: unknown } | undefined>;

beforeAll(async () => {
  rootDir = mkdtempSync(join(tmpdir(), "nitro import glob space "));
  importer = join(rootDir, "server/feature.ts");
  const files = {
    "package.json": JSON.stringify({ type: "module" }),
    "server/migrations/first.ts": `globalThis.__globSideEffects = ["first"]; export default "first";`,
    "server/migrations/second file.ts": `globalThis.__globSideEffects.push("second"); export const value = "second";`,
    "server/migrations/excluded.ts": "export default false;",
    "server/notes/readme.md": "# Raw migration note\n",
  };
  for (const [path, contents] of Object.entries(files)) {
    const file = join(rootDir, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, contents);
  }
  nitro = await createNitro({
    rootDir,
    serverDir: "server",
    builder: "rolldown",
    alias: { "#migrations": "./server/migrations" },
    logLevel: 0,
  });
  const plugin = await importGlob(nitro);
  const hook = plugin.transform as { handler: Function };
  const withMetadata = hook.handler.call(
    { addWatchFile: () => {}, meta: { role: "route-meta" } },
    `const modules = import.meta.glob("./migrations/first.ts");`,
    importer
  );
  expect(withMetadata.meta).toEqual({ role: "route-meta" });

  transform = async (code, id = importer) =>
    hook.handler.call(
      {
        error: (message: string) => Promise.reject(new Error(message)),
        addWatchFile: () => {},
      },
      code,
      id
    );
});

afterAll(async () => {
  await nitro?.close();
});

describe("import.meta.glob transform", () => {
  it("emits lazy imports without eagerly evaluating matched modules", async () => {
    const result = await transform(
      `const lazy = import.meta.glob<{ default: string }>("./migrations/first.ts");`
    );
    const resultAll = await transform(`const migrations = import.meta.glob("./migrations/*.ts");`);
    expect(resultAll?.code).toContain(`() => import("./migrations/second file.ts")`);
    expect(resultAll?.code).toContain(`"./migrations/excluded.ts"`);
    expect(result?.code).toContain(`() => import("./migrations/first.ts")`);

    expect(result?.code).not.toMatch(/import\s+["']\.\/migrations/);
  });

  it("emits eager modules, static pattern keys, and POSIX paths", async () => {
    const result = await transform(
      `const migrations = import.meta.glob("./migrations/{first,excluded}.ts", { eager: true });`,
      process.platform === "win32" ? normalize(importer) : importer
    );
    expect(result).not.toBeInstanceOf(Error);
    expect(result?.code).toContain(`from "./migrations/first.ts"`);
    expect(result?.code).toMatch(/"\.\/migrations\/first\.ts": __nitro_glob_\d+_\d+/);
    expect(result?.code).toContain("import * as __nitro_glob_0_0");
    expect(result?.code).not.toContain("C:");
  });

  it("selects a named export and imports raw files", async () => {
    const named = await transform(
      `const migrations = import.meta.glob("./migrations/*.ts", { import: "value" });`
    );
    expect(named?.code).toContain(
      `() => import("./migrations/second file.ts").then((__m) => __m["value"])`
    );
    expect(named?.code).not.toMatch(/^import /m);
    expect(named?.code).toContain(`"./migrations/second file.ts"`);

    const eager = await transform(
      `const migrations = import.meta.glob("./migrations/second file.ts", { eager: true, import: "value" });`
    );
    expect(eager?.code).toContain(`import { value as __nitro_glob_0_0 }`);

    const notes = await transform(
      `const notes = import.meta.glob("./notes/*.md", { as: "raw", eager: true });`
    );
    expect(notes?.code).toContain(`import __nitro_glob_0_0 from "text:./notes/readme.md"`);
    expect(notes?.code).toContain(`"./notes/readme.md": __nitro_glob_0_0`);
  });

  it("emits lazy namespace imports for import '*'", async () => {
    const result = await transform(
      `const migrations = import.meta.glob("./migrations/first.ts", { import: "*" });`
    );
    expect(result?.code).toContain(
      `"./migrations/first.ts": () => import("./migrations/first.ts")`
    );
    expect(result?.code).not.toContain('__m["*"]');
  });

  it("supports multiple literal patterns, aliases, and static exclusions", async () => {
    const result = await transform(
      `const migrations = import.meta.glob(["#migrations/*.ts", "./migrations/*.ts", "./notes/*.md"], { ignore: ["#migrations/first.ts", "./notes/ignored.md"] });`
    );
    expect(result?.code).not.toContain(`"/server/migrations/first.ts"`);
    expect(result?.code).not.toContain(`"./migrations/first.ts"`);
    expect(result?.code).not.toContain(`"./notes/ignored.md"`);
    expect(result?.code).toContain(`"/server/migrations/second file.ts"`);
    expect(result?.code).toContain(`"./notes/readme.md"`);
  });

  it("preserves directives and keeps lazy named imports deferred", async () => {
    const result = await transform(
      `"use strict"; const modules = import.meta.glob("/server/migrations/first.ts", { import: "default" });`,
      "/app/handler.ts"
    );
    expect(result?.code).toMatch(/^"use strict"/);
    expect(result?.code).toContain(".then");
    expect(result?.code).not.toContain(`import __nitro_glob`);
  });

  it("resolves root globs against the Nitro project root", async () => {
    const result = await transform(
      `const modules = import.meta.glob("/server/migrations/first.ts", { eager: true });`
    );
    expect(result?.code).toContain(`"/server/migrations/first.ts"`);
    expect(result?.code).toContain(`from "./migrations/first.ts"`);
  });

  it("uses POSIX importer-relative specifiers for Windows drive paths", () => {
    expect(
      toImportPath(
        "C:\\project with spaces\\server\\feature.ts",
        "C:/project with spaces/server/migrations/second file.ts"
      )
    ).toBe("./migrations/second file.ts");
    expect(toImportPath("C:/project/routes.ts", "D:/project/migrations/first.ts")).toBe(
      "D:/project/migrations/first.ts"
    );
  });

  it("uses source-ordered substitutions for nested calls", async () => {
    const result = await transform(`
      const lazy = import.meta.glob("./migrations/first.ts");
      const eager = import.meta.glob("./migrations/second file.ts", { eager: true });
    `);
    expect(result?.code).toContain(
      `import * as __nitro_glob_1_0 from "./migrations/second file.ts"`
    );
    expect(result?.code).toContain(
      `const lazy = ({ "./migrations/first.ts": () => import("./migrations/first.ts") })`
    );
    expect(result?.map).toBeTruthy();
  });

  it("preserves existing transform metadata", async () => {
    const plugin = await importGlob(nitro);
    const onDemand = plugin.transform as {
      handler(this: unknown, code: string, id: string): unknown;
    };
    const result = onDemand.handler.call(
      { addWatchFile() {}, meta: { role: "route" } },
      `const modules = import.meta.glob("./migrations/first.ts");`,
      importer
    );
    expect(result).toMatchObject({ meta: { role: "route" } });
  });

  it("does not execute matched files while transforming eager imports", async () => {
    const globals = globalThis as { __globSideEffects?: string[] };
    delete globals.__globSideEffects;
    expect(
      await transform(`const unused = import.meta.glob("./migrations/*.ts", { eager: true });`)
    ).toBeDefined();
    expect(globals.__globSideEffects).toBeUndefined();
  });

  it("leaves comments, strings, templates, and other import.meta properties untouched", async () => {
    const source = `
      // import.meta.glob("./migrations/excluded.ts")
      /* import.meta.glob("./notes/*.md", { eager: true }) */
      const a = "import.meta.glob('./migrations/*.ts')";
      const b = \`import.meta.glob("./notes/*.md")\`;
      const c = import.meta.url;
      import.meta.env.TEST;
    `;
    expect(await transform(source)).toBeUndefined();
  });

  it.each([
    `import.meta.glob(patterns)`,
    `import.meta.glob(\`./migrations/\${name}.ts\`)`,
    `import.meta.glob("./migrations/*.ts", options)`,
    `import.meta.glob("./migrations/*.ts", { eager: eagerly })`,
    `import.meta.glob("./migrations/*.ts", { query: "?url" })`,
    `import.meta.glob("./migrations/*.ts", { as: "url" })`,
    `import.meta.glob["call"](null, "./migrations/*.ts")`,
    `import.meta.glob?.("./migrations/*.ts")`,
    `import.meta?.glob("./migrations/*.ts")`,
    `import.meta["glob" + suffix]("./migrations/*.ts")`,
    `import.meta.glob("./migrations/*.ts", { eager: true, import: "not-an-identifier" })`,
    `import.meta.glob("./migrations/*.ts", { as: "raw", import: "default" })`,
    `import.meta.glob("migrations/*.ts")`,
    `import.meta.glob`,
  ])(`rejects unsupported syntax actionably: %s`, async (source) => {
    await expect(transform(source)).rejects.toThrow(/import\.meta\.glob/);
  });

  it("only parses modules that contain a possible glob call", async () => {
    await nitro.close();
    nitro = await createNitro({ rootDir, builder: "vite", logLevel: 0 });
    const plugin = await importGlob(nitro);
    expect(plugin.transform).toBeUndefined();
  });
});
