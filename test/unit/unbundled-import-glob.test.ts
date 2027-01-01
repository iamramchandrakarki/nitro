import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "pathe";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startUnbundledServer, type UnbundledServer } from "../../src/build/unbundled/serve.ts";

let rootDir: string;
let server: UnbundledServer;

beforeAll(async () => {
  rootDir = mkdtempSync(join(tmpdir(), "nitro unbundled glob space "));
  const files = {
    "package.json": JSON.stringify({ type: "module" }),
    "server/state.ts": "export const loaded: string[] = [];",
    "server/migrations/first.ts": `
      import { loaded } from "../state";
      loaded.push("first");
      export default "first";
    `,
    "server/migrations/second file.ts": `
      import { loaded } from "../state";
      loaded.push("second");
      export const value = "second";
    `,
    "server/migrations/ignored.ts": `
      throw new Error("An excluded import.meta.glob module was evaluated");
    `,
    "server/notes/note.md": "# Raw note\n",
    "server/routes/index.ts": `
      import { loaded } from "../state";
      const lazy = import.meta.glob(
        "../migrations/*.ts",
        { ignore: "../migrations/ignored.ts" }
      );
      const eager = import.meta.glob("#migrations/first.ts", { eager: true, import: "default" });
      const named = import.meta.glob("../migrations/second file.ts", { import: "value" });
      const raw = import.meta.glob("../notes/*.md", { eager: true, as: "raw" });
      export default async () => {
        const before = [...loaded];
        const first = await lazy["../migrations/first.ts"]();
        const namedValue = await named["../migrations/second file.ts"]();
        return { before, after: [...loaded], first: first.default, lazyKeys: Object.keys(lazy), named: namedValue, eager, raw };
      };
    `,
  };
  for (const [path, contents] of Object.entries(files)) {
    const file = join(rootDir, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, contents);
  }
  writeFileSync(
    join(rootDir, "nitro.config.mjs"),
    `export default { serverDir: "./server", alias: { "#migrations": ${JSON.stringify(join(rootDir, "server/migrations"))} } };`
  );
  server = await startUnbundledServer({
    rootDir,
    listen: { port: 0, hostname: "127.0.0.1", entryOptions: false },
  });
}, 40_000);

afterAll(async () => {
  await server?.close();
  if (rootDir) {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

describe("builder: false: import.meta.glob", () => {
  it("serves deferred, eager, aliased, named, raw and excluded imports", async () => {
    const response = await server.runner.fetch("/");
    const body = await response.json();
    expect(body).toEqual({
      before: ["first"],
      after: ["first", "second"],
      first: "first",
      lazyKeys: ["../migrations/first.ts", "../migrations/second file.ts"],
      named: "second",
      eager: { "/server/migrations/first.ts": "first" },
      raw: { "../notes/note.md": "# Raw note\n" },
    });
  });
});
