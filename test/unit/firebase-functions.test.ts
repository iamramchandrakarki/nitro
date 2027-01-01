import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { join } from "pathe";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resolvePreset } from "../../src/presets/_resolve.ts";
import { createNitro } from "../../src/nitro.ts";
import type { Nitro } from "nitro/types";
import { build } from "../../src/build/build.ts";

let rootDir: string;

beforeEach(async () => {
  rootDir = await mkdtemp(join(tmpdir(), "nitro-firebase-functions-"));
  await writeFile(
    join(rootDir, "package.json"),
    JSON.stringify({
      private: true,
      type: "module",
      dependencies: {
        "firebase-admin": "^14.7.0",
        "firebase-functions": "^7.4.1",
      },
    })
  );
  await symlink(join(process.cwd(), "node_modules"), join(rootDir, "node_modules"), "dir");
});

afterEach(async () => {
  await rm(rootDir, { recursive: true, force: true });
});

async function compile(nitro: Nitro) {
  await mkdir(nitro.options.output.serverDir, { recursive: true });
  await writeFile(
    join(nitro.options.output.serverDir, "package.json"),
    JSON.stringify({ dependencies: { h3: "^2.0.0" } }),
    "utf8"
  );
  await nitro.hooks.callHook("build:before", nitro);
  await nitro.hooks.callHook("compiled", nitro);
  return nitro;
}

async function readConfig() {
  return JSON.parse(await readFile(join(rootDir, "firebase.json"), "utf8"));
}

async function createFirebase(config: Record<string, unknown> = {}, root = rootDir) {
  return createNitro({ preset: "firebase_functions", rootDir: root, ...config });
}

describe("firebase functions preset", () => {
  it("resolves independently of firebase app hosting", async () => {
    const opts = { compatibilityDate: "2026-01-01", dev: false, static: false } as const;
    const firebase = await resolvePreset("firebase_functions", opts);
    const appHosting = await resolvePreset("firebase-app-hosting", opts);
    const staticFirebase = await resolvePreset("firebase_functions", { ...opts, static: true });

    expect(firebase?._meta?.name).toBe("firebase-functions");
    expect(await resolvePreset("firebase-functions", opts)).toEqual(firebase);
    expect(appHosting?._meta?.name).toBe("firebase-app-hosting");
    expect(appHosting).not.toHaveProperty("firebaseFunctions");
    expect(staticFirebase?._meta?.static).toBe(true);
  });

  it("loads static mode from the project config", async () => {
    await writeFile(
      join(rootDir, "nitro.config.ts"),
      'export default { preset: "firebase_functions", static: true };'
    );
    const nitro = await createNitro({ rootDir });
    expect(nitro.options.static).toBe(true);
    await nitro.hooks.callHook("build:before", nitro);
    expect(nitro.options.prerender.routes).toContain("/");
    expect(nitro.options.prerender.crawlLinks).toBe(true);
    await nitro.close();

    const noCrawl = await createNitro({ rootDir, prerender: { crawlLinks: false } });
    await noCrawl.hooks.callHook("build:before", noCrawl);
    expect(noCrawl.options.prerender.crawlLinks).toBe(false);
    await noCrawl.close();
  });

  it("sets the custom deploy target before build metadata is generated", async () => {
    const nitro = await createFirebase({ firebaseFunctions: { serverFunctionName: "nitroApi" } });
    await nitro.hooks.callHook("build:before", nitro);
    expect(nitro.options.commands.deploy).toBe(
      "npx firebase-tools deploy --only hosting,functions:nitroApi"
    );
    await nitro.close();
  });

  it("writes a deployable firebase config and functions package", async () => {
    const nitro = await compile(
      await createFirebase({
        firebaseFunctions: {
          serverFunctionName: "nitroApi",
          httpsOptions: { region: ["europe-west1", "us-west1"], secrets: ["API_SECRET"] },
        },
      })
    );

    expect(await readConfig()).toEqual({
      functions: { source: ".output/server", runtime: "nodejs22" },
      hosting: {
        public: ".output/public",
        cleanUrls: true,
        rewrites: [{ source: "**", function: "nitroApi" }],
      },
    });
    expect(nitro.options.preset).toBe("firebase-functions");
    expect(
      JSON.parse(await readFile(join(nitro.options.output.serverDir, "package.json"), "utf8"))
    ).toMatchObject({
      main: "index.mjs",
      engines: { node: "22" },
      dependencies: {
        "firebase-functions": expect.stringMatching(/^\^/),
        "firebase-admin": expect.stringMatching(/^\^/),
        h3: "^2.0.0",
      },
    });
    expect(nitro.options.commands.deploy).toBe(
      "npx firebase-tools deploy --only hosting,functions:nitroApi"
    );
    const entryTemplate = nitro.options.virtual[nitro.options.entry];
    const optionsTemplate = nitro.options.virtual["#nitro-internal/virtual/firebase-functions"];
    expect(typeof entryTemplate).toBe("function");
    expect(typeof optionsTemplate).toBe("function");
    if (typeof entryTemplate === "function" && typeof optionsTemplate === "function") {
      expect(await entryTemplate()).toContain("{ server as nitroApi }");
      expect(await optionsTemplate()).toContain('"region":["europe-west1","us-west1"]');
      expect(await optionsTemplate()).toContain('"secrets":["API_SECRET"]');
    }
    await nitro.close();
  });

  it("writes Node 24 when configured", async () => {
    const nitro = await compile(await createFirebase({ firebaseFunctions: { nodeVersion: "24" } }));
    expect(await readConfig()).toMatchObject({ functions: { runtime: "nodejs24" } });
    expect(
      JSON.parse(await readFile(join(nitro.options.output.serverDir, "package.json"), "utf8"))
    ).toMatchObject({ engines: { node: "24" } });
    await nitro.close();
  });

  it("keeps custom config and removes only generated functions for static output", async () => {
    await writeFile(
      join(rootDir, "firebase.json"),
      JSON.stringify({
        emulators: { functions: { port: 5001 } },
        hosting: {
          public: "custom-public",
          cleanUrls: false,
          rewrites: [{ source: "/legacy/**", function: "legacy" }],
        },
      })
    );
    const staticNitro = await compile(await createFirebase({ static: true }));
    expect(staticNitro.options.commands.deploy).toBe("npx firebase-tools deploy --only hosting");
    expect(await readConfig()).toEqual({
      emulators: { functions: { port: 5001 } },
      hosting: {
        public: ".output/public",
        cleanUrls: false,
        rewrites: [{ source: "/legacy/**", function: "legacy" }],
      },
    });
    await staticNitro.close();

    const serverNitro = await compile(await createFirebase());
    expect(await readConfig()).toMatchObject({
      functions: { source: ".output/server" },
      hosting: {
        rewrites: [
          { source: "/legacy/**", function: "legacy" },
          { source: "**", function: "server" },
        ],
      },
    });
    await serverNitro.close();

    await compile(await createFirebase({ static: true }));
    expect(await readConfig()).not.toHaveProperty("functions");
  });

  it("retains unrelated function codebases during static cleanup", async () => {
    await writeFile(
      join(rootDir, "firebase.json"),
      JSON.stringify({
        functions: [{ source: "legacy", codebase: "legacy" }, { source: ".output/server" }],
      })
    );
    const nitro = await compile(await createFirebase({ static: true }));
    expect(await readConfig()).toMatchObject({
      functions: [{ source: "legacy", codebase: "legacy" }],
    });
    await nitro.close();
  });

  it("configures only the selected multi-site hosting target", async () => {
    await writeFile(
      join(rootDir, "firebase.json"),
      JSON.stringify({
        hosting: [
          { target: "app", public: "app-public" },
          { target: "admin", rewrites: [{ source: "/legacy/**", function: "legacy" }] },
        ],
      })
    );
    const nitro = await compile(
      await createFirebase({ firebaseFunctions: { hostingSite: "admin" } })
    );
    expect(await readConfig()).toMatchObject({
      hosting: [
        { target: "app", public: "app-public" },
        {
          target: "admin",
          public: ".output/public",
          cleanUrls: true,
          rewrites: [
            { source: "/legacy/**", function: "legacy" },
            { source: "**", function: "server" },
          ],
        },
      ],
    });
    await nitro.close();
  });

  it("rejects ambiguous multi-site configuration", async () => {
    await writeFile(
      join(rootDir, "firebase.json"),
      JSON.stringify({ hosting: [{ target: "app" }, { target: "admin" }] })
    );
    const multiple = await createFirebase();
    await expect(compile(multiple)).rejects.toThrow("Set `firebaseFunctions.hostingSite`");
    await multiple.close();

    await writeFile(
      join(rootDir, "firebase.json"),
      JSON.stringify({ hosting: [{ target: "app" }, { target: "app" }] })
    );
    const duplicates = await createFirebase({ firebaseFunctions: { hostingSite: "app" } });
    await expect(compile(duplicates)).rejects.toThrow("exactly one Hosting site");
    await duplicates.close();
  });

  it("rejects invalid options and missing SDKs with actionable errors", async () => {
    for (const serverFunctionName of ["invalid-name", "function", "with space"]) {
      const nitro = await createFirebase({ firebaseFunctions: { serverFunctionName } });
      await expect(compile(nitro)).rejects.toThrow("valid JavaScript identifier");
      await nitro.close();
    }
    const node = await createFirebase({
      firebaseFunctions: { nodeVersion: "20" as "22" },
    });
    await expect(compile(node)).rejects.toThrow("supports Node.js 22 and 24");
    await node.close();

    await rm(join(rootDir, "node_modules"), { force: true });
    const missing = await createFirebase();
    await expect(compile(missing)).rejects.toThrow("firebase-functions");
    await missing.close();
  });

  it(
    "builds and serves HTTP requests through a gen 2 ESM function",
    { timeout: 120_000 },
    async () => {
      await writeFile(
        join(rootDir, "hello.ts"),
        'import { defineHandler } from "nitro"; export default defineHandler(() => "Firebase gen 2");'
      );
      const nitro = await createFirebase({
        builder: "rollup",
        handlers: [{ route: "/hello", handler: join(rootDir, "hello.ts") }],
        firebaseFunctions: { httpsOptions: { region: "europe-west1" } },
      });
      nitro.logger.level = 0;
      await build(nitro);

      const { server } = await import(
        pathToFileURL(join(nitro.options.output.serverDir, "index.mjs")).href
      );
      expect(server).toHaveProperty(["__trigger", "platform"], "gcfv2");
      expect(server).toHaveProperty(["__trigger", "regions"], ["europe-west1"]);

      const httpServer = createServer(server);
      await new Promise<void>((resolve) => httpServer.listen(0, "127.0.0.1", resolve));
      try {
        const { port } = httpServer.address() as AddressInfo;
        const response = await fetch(`http://127.0.0.1:${port}/hello`);
        expect(response.status).toBe(200);
        expect(await response.text()).toBe("Firebase gen 2");
      } finally {
        await new Promise<void>((resolve, reject) => {
          httpServer.close((error) => (error ? reject(error) : resolve()));
          httpServer.closeAllConnections();
        });
      }
      await nitro.close();
    }
  );

  it("does not write Functions configuration for firebase app hosting", async () => {
    const nitro = await createFirebase(
      { preset: "firebase_app_hosting", firebase: { appHosting: { cpu: 2 } } },
      rootDir
    );
    await compile(nitro);
    expect(nitro.options.firebaseFunctions).toBeUndefined();
    expect(nitro.options.firebase?.appHosting?.cpu).toBe(2);
    await expect(readConfig()).rejects.toMatchObject({ code: "ENOENT" });
    await nitro.close();
  });
});
