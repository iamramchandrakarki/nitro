import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { execa } from "execa";
import { getRandomPort } from "get-port-please";
import { dirname, join } from "pathe";
import { afterAll, describe, expect, it } from "vitest";
import { build, createNitro, prepare } from "../../src/builder.ts";
import { waitForServer } from "../presets/_wait-for-server.ts";

// Real Rspack build and server runtime, run by the Rspack CI job.
describe.skipIf(process.env.NITRO_BUILDER !== "rspack")("rspack: import.meta.glob", () => {
  it("supports deferred, eager, aliased, named, raw, and excluded imports", async () => {
    const rootDir = mkdtempSync(join(tmpdir(), "nitro rspack glob "));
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
      "server/migrations/lazy.ts": `
        import { loaded } from "../state";
        loaded.push("lazy");
        export default "lazy";
      `,
      "server/migrations/ignored.ts": `
        import { loaded } from "../state";
        loaded.push("ignored");
      `,
      "server/notes/note.md": "# Raw note\n",
      "server/routes/health.ts": `
        import { defineHandler } from "nitro/h3";
        export default defineHandler(() => ({ ready: true }));
      `,
      "server/routes/index.ts": `
        import { defineHandler } from "nitro/h3";
        import { loaded } from "../state";
        const lazy = import.meta.glob<{ default: string }>(
          ["../migrations/*.ts", "../migrations/ignored.ts"],
          { ignore: "../migrations/ignored.ts" }
        );
        const eager = import.meta.glob<string>("../migrations/first.ts", { eager: true, import: "default" });
        const named = import.meta.glob<string>("#migrations/second file.ts", { eager: true, import: "value" });
        const raw = import.meta.glob("../notes/*.md", { eager: true, as: "raw" });
        export default defineHandler(async () => {
          const before = [...loaded];
          const lazyDefault = await lazy["../migrations/lazy.ts"]();
          return { before, after: [...loaded], eager, named, raw, lazyDefault: lazyDefault.default };
        });
      `,
    };
    try {
      for (const [path, contents] of Object.entries(files)) {
        const file = join(rootDir, path);
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, contents);
      }
      const nitro = await createNitro({
        rootDir,
        serverDir: "./server",
        builder: "rspack",
        preset: "node",
        alias: { "#migrations": join(rootDir, "server/migrations") },
        compatibilityDate: "latest",
        logLevel: 0,
        sourcemap: false,
      });
      let serverDir: string;
      try {
        await prepare(nitro);
        await build(nitro);
        serverDir = nitro.options.output.serverDir;
      } finally {
        await nitro.close();
      }

      const port = await getRandomPort();
      const child = execa(process.execPath, [join(serverDir, "index.mjs")], {
        cwd: rootDir,
        env: { ...process.env, NITRO_PORT: String(port), NITRO_HOST: "127.0.0.1" },
        reject: false,
      });
      let stderr = "";
      child.stderr?.on("data", (chunk) => {
        stderr += chunk;
      });
      try {
        await waitForServer(`http://127.0.0.1:${port}/health`, child.nodeChildProcess!);
        const response = await fetch(`http://127.0.0.1:${port}/`);
        const expected = {
          before: ["first", "second"],
          after: ["first", "second", "lazy"],
          eager: { "../migrations/first.ts": "first" },
          named: { "/server/migrations/second file.ts": "second" },
          raw: { "../notes/note.md": "# Raw note\n" },
          lazyDefault: "lazy",
        };
        expect(await response.json(), stderr).toEqual(expected);
        const cachedResponse = await fetch(`http://127.0.0.1:${port}/`);
        expect(await cachedResponse.json(), stderr).toEqual({
          ...expected,
          before: expected.after,
          after: expected.after,
        });
      } finally {
        child.kill("SIGKILL");
      }
    } finally {
      rmSync(rootDir, { recursive: true, force: true });
    }
  }, 40_000);
});
