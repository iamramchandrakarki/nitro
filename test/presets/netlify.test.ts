import { existsSync, promises as fsp } from "node:fs";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import type { Context as FunctionContext } from "@netlify/functions";
import { execa, execaSync } from "execa";
import { destr } from "destr";
import { join, resolve } from "pathe";
import { describe, expect, it, vi } from "vitest";
import type { Nitro } from "nitro/types";
import type { ServerRequest } from "srvx";
import { restoreRewrittenRequest } from "../../src/presets/netlify/runtime/_request.ts";
import {
  generateNetlifyEdgeFunction,
  generateNetlifyFunction,
  getStaticPaths,
  writeConfig,
} from "../../src/presets/netlify/utils.ts";
import { getPresetTmpDir, setupTest, testNitro } from "../tests.ts";
import { testBuiltinImports } from "./_builtin-imports.ts";
import { testRouteAccess } from "./_route-access.ts";

describe("nitro:preset:netlify", async () => {
  const ctx = await setupTest("netlify", {
    config: {
      output: {
        publicDir: resolve(getPresetTmpDir("netlify"), "dist"),
      },
      netlify: {
        config: {
          images: {
            remote_images: ["https://example.com/.*"],
          },
        },
      },
    },
  });
  testNitro(
    ctx,
    async () => {
      const { default: handler } = (await import(resolve(ctx.outDir, "server/main.mjs"))) as {
        default: (req: Request, _ctx: FunctionContext) => Promise<Response>;
      };
      return async ({ url: rawRelativeUrl, headers, method, body }) => {
        // creating new URL object to parse query easier
        const url = new URL(`https://example.com${rawRelativeUrl}`);
        const req = new Request(url, {
          headers: headers ?? {},
          method,
          body,
        });
        const res = await handler(req, {} as FunctionContext);
        return res;
      };
    },
    (_ctx, callHandler) => {
      testRouteAccess({ fetch: (url, opts) => callHandler({ url, ...opts }) });

      it("adds route rules - redirects", async () => {
        const redirects = await fsp.readFile(resolve(ctx.outDir, "../dist/_redirects"), "utf8");

        expect(redirects).toMatchInlineSnapshot(`
          "/private/*\t/.netlify/functions/server\t200!
          /access-assets/public/reset.txt\t/access-assets/public/reset.txt\t200
          /access-assets/public/*\t/.netlify/functions/server\t200!
          /access-assets/private/*\t/.netlify/functions/server\t200!
          /access-internal.txt\t/.netlify/functions/server\t200!
          /rules/access-inherit\t/.netlify/functions/server\t200!
          /rules/access-inherit/reset\t/rules/access-inherit/reset\t200
          /rules/access-inherit/*\t/.netlify/functions/server\t200!
          /rules/access-external\t/.netlify/functions/server\t200!
          /rules/access\t/.netlify/functions/server\t200!
          /access-assets/* /access-assets/:splat 200

          /rules/nested/override	/other	302!
          /rules/nested/*	/base	302!
          /rules/redirect	/base	302!
          /rules/redirect/legacy/*	/:splat	302!
          /rules/redirect/wildcard-query/*	/target?param=:splat	301!
          /rules/redirect/wildcard/*	https://nitro.build/:splat	302!
          /rules/redirect/obj	https://nitro.build/	301!
          "
        `);
      });

      it("adds route rules - headers", async () => {
        const headers = await fsp.readFile(resolve(ctx.outDir, "../dist/_headers"), "utf8");

        expect(headers).toMatchInlineSnapshot(`
          "/build/*
            cache-control: public, max-age=3600, immutable
          /single-headers/*
            x-single: single
          /rules/matched/:id
            x-matched: param
          /rules/matched/*
            x-matched: wildcard
          /rules/nested/*
            x-test: test
          /rules/cors
            access-control-allow-methods: GET
          /rules/headers
            cache-control: s-maxage=60
          /*
            x-test: test
          "
        `);
      });

      it("writes config.json", async () => {
        const config = await fsp
          .readFile(resolve(ctx.outDir, "../config.json"), "utf8")
          .then((r) => JSON.parse(r));
        expect(config).toMatchInlineSnapshot(`
          {
            "images": {
              "remote_images": [
                "https://example.com/.*",
              ],
            },
          }
        `);
      });

      // https://github.com/nitrojs/nitro/issues/5035
      // Only existing public files are excluded: missing ones still reach the
      // function for its `no-store` 404 instead of an immutable Netlify 404.
      it("writes server/server.mjs with public CDN exceptions", async () => {
        const nitro = {
          options: {
            routeRules: {},
            framework: { name: "nitro", version: "3.x" },
          },
        } as unknown as Nitro;
        expect(await generateNetlifyFunction(nitro)).toMatchInlineSnapshot(`
          "export { default } from "./main.mjs";
          export const config = {
            name: "server handler",
            generator: "nitro@3.x",
            path: "/*",
            nodeBundler: "none",
            includedFiles: ["**"],
            excludedPath: ["/.netlify/*"],
            preferStatic: true,
          };"
        `);
      });

      it("keeps protected static files ahead of Netlify's CDN", async () => {
        const serverFunctionFile = await fsp.readFile(
          resolve(ctx.outDir, "server/server.mjs"),
          "utf8"
        );
        const excludedPath = JSON.parse(
          serverFunctionFile.match(/excludedPath: (\[.*\])/)![1]
        ) as string[];
        expect(serverFunctionFile).toContain("preferStatic: false");
        expect(excludedPath[0]).toBe("/.netlify/*");
        expect(excludedPath).toContain("/access-assets/public/reset.txt");
        expect(excludedPath).toContain("/foo.css");
        expect(excludedPath).not.toContain("/access-assets/private/protected.txt");
        expect(excludedPath).not.toContain("/access-assets/private/protected.txt.br");
        expect(excludedPath).not.toContain("/access-internal.txt.gz");
      });

      it("serves packaged protected assets without the publish tree", async () => {
        const isolatedDir = await fsp.mkdtemp(join(tmpdir(), "nitro-netlify-artifact-"));
        const publicDir = ctx.nitro!.options.output.publicDir;
        const hiddenPublicDir = resolve(publicDir, "../dist-hidden");
        const expectedGzip = await fsp.readFile(
          join(publicDir, "access-assets/private/large.txt.gz")
        );
        await fsp.cp(ctx.outDir, isolatedDir, { recursive: true });
        await fsp.rename(publicDir, hiddenPublicDir);
        try {
          const script = `
            const { default: handler } = await import(${JSON.stringify(pathToFileURL(join(isolatedDir, "server/main.mjs")).href)});
            const requests = [
              ["/.netlify/functions/server", { "x-netlify-original-pathname": "/access-assets/private/protected.txt" }],
              ["/.netlify/functions/server", { "x-netlify-original-pathname": "/rules/fetch-access-asset", "x-netlify-original-search": "query=yes" }],
              ["/access-internal.txt", { range: "bytes=0-7" }],
              ["/.netlify/functions/server", { "x-netlify-original-pathname": "/rules/fetch-access-asset-gzip" }],
              ["/.netlify/functions/server", { "x-netlify-original-pathname": "/access-assets/private/large.txt.gz" }],
              ["/rules/access-external", { "x-netlify-original-pathname": "/access-assets/private/protected.txt" }],
              ["/.netlify/functions/server", { "x-netlify-original-pathname": "//attacker.invalid/private", "x-netlify-original-search": "%" }],
            ];
            const results = [];
            for (const [path, headers] of requests) {
              const response = await handler(new Request(new URL(path, "https://example.com"), { headers }), {});
              results.push({ status: response.status, headers: Object.fromEntries(response.headers), body: Buffer.from(await response.arrayBuffer()).toString("base64") });
            }
            console.log(JSON.stringify(results));
          `;
          const { stdout } = await execa(process.execPath, [
            "--input-type=module",
            "--eval",
            script,
          ]);
          const [denied, internal, external, encoded, directCopy, spoofedHeader, malformed] =
            destr<{ status: number; headers: Record<string, string>; body: string }[]>(stdout);
          const body = (result: { body: string }) => Buffer.from(result.body, "base64").toString();

          expect(denied.status).toBe(404);
          expect(body(denied)).not.toContain("internal static asset");

          expect(internal.status).toBe(200);
          expect(destr(body(internal))).toEqual({
            status: 206,
            body: "internal",
            contentType: "text/plain; charset=utf-8",
            contentRange: "bytes 0-7/22",
          });

          expect(external.status).toBe(206);
          expect(body(external)).toBe("internal");

          expect(encoded.status).toBe(200);
          expect(encoded.headers["content-encoding"]).toBe("gzip");
          expect(Buffer.from(encoded.body, "base64")).toEqual(expectedGzip);

          expect(directCopy.status).toBe(404);
          expect(body(directCopy)).not.toContain("protected compressed content");

          expect(spoofedHeader.status).toBe(200);
          expect(body(spoofedHeader)).toBe("ok");
          expect(malformed.status).toBe(404);
          expect(body(malformed)).not.toContain("internal static asset");
        } finally {
          await fsp.rename(hiddenPublicDir, publicDir);
          await fsp.rm(isolatedDir, { recursive: true, force: true });
        }
      });

      describe("restoreRewrittenRequest", () => {
        it("restores Netlify's original URL without losing server request properties", async () => {
          const waitUntil = vi.fn();
          const request = Object.assign(
            new Request("https://example.com/.netlify/functions/server?rewrite=true", {
              method: "POST",
              body: "payload",
              headers: {
                "x-netlify-original-pathname": "/private/a%20b",
                "x-netlify-original-search": "query=a%26b",
                "x-test": "retained",
              },
            }) as ServerRequest,
            {
              context: { test: true },
              runtime: { name: "netlify" },
              waitUntil,
              ip: "127.0.0.1",
            }
          );
          const restored = restoreRewrittenRequest(request) as ServerRequest;
          expect(restored.url).toBe("https://example.com/private/a%20b?query=a%26b");
          expect(restored.method).toBe("POST");
          expect(await restored.text()).toBe("payload");
          expect(restored.headers.get("x-test")).toBe("retained");
          expect(restored.headers.has("x-netlify-original-pathname")).toBe(false);
          expect(restored.headers.has("x-netlify-original-search")).toBe(false);
          expect(restored.context).toBe(request.context);
          expect(restored.runtime).toBe(request.runtime);
          expect(restored.waitUntil).toBe(waitUntil);
          expect(restored.ip).toBe("127.0.0.1");
        });

        it("only trusts valid original paths on function endpoints", () => {
          const ordinary = new Request("https://example.com/ordinary", {
            headers: { "x-netlify-original-pathname": "/private/protected.txt" },
          });
          expect(restoreRewrittenRequest(ordinary)).toBe(ordinary);
          for (const endpoint of ["functions", "edge-functions"]) {
            for (const pathname of [
              "//attacker.invalid/private",
              "https://attacker.invalid/private",
            ]) {
              const invalid = new Request(`https://example.com/.netlify/${endpoint}/server`, {
                headers: { "x-netlify-original-pathname": pathname },
              });
              expect(restoreRewrittenRequest(invalid)).toBe(invalid);
            }
          }
        });
      });

      describe("matching ISR route rule with no max-age", () => {
        it("sets Netlify-CDN-Cache-Control header with revalidation after 1 year and durable directive", async () => {
          const { headers } = await callHandler({ url: "/rules/isr" });
          expect((headers as Record<string, string>)["netlify-cdn-cache-control"]).toBe(
            "public, max-age=31536000, must-revalidate, durable"
          );
        });

        it("sets Cache-Control header with immediate revalidation", async () => {
          const { headers } = await callHandler({ url: "/rules/isr" });
          expect((headers as Record<string, string>)["cache-control"]).toBe(
            "public, max-age=0, must-revalidate"
          );
        });
      });

      it("does not overwrite a Netlify-CDN-Cache-Control header set by the handler", async () => {
        const { headers } = await callHandler({ url: "/rules/isr/cdn-cache-control" });
        expect((headers as Record<string, string>)["netlify-cdn-cache-control"]).toBe("no-store");
        expect((headers as Record<string, string>)["cache-control"]).toBe(
          "public, max-age=0, must-revalidate"
        );
      });

      describe("matching ISR route rule with a max-age", () => {
        it("sets Netlify-CDN-Cache-Control header with SWC=1yr, given max-age, and durable directive", async () => {
          const { headers } = await callHandler({ url: "/rules/isr-ttl" });
          expect((headers as Record<string, string>)["netlify-cdn-cache-control"]).toBe(
            "public, max-age=60, stale-while-revalidate=31536000, durable"
          );
        });

        it("sets Cache-Control header with immediate revalidation", async () => {
          const { headers } = await callHandler({ url: "/rules/isr-ttl" });
          expect((headers as Record<string, string>)["cache-control"]).toBe(
            "public, max-age=0, must-revalidate"
          );
        });
      });

      it("does not overwrite Cache-Control headers given a matching non-ISR route rule", async () => {
        const { headers } = await callHandler({ url: "/rules/dynamic" });
        expect((headers as Record<string, string>)["cache-control"]).not.toBeDefined();
        expect((headers as Record<string, string>)["netlify-cdn-cache-control"]).not.toBeDefined();
      });

      // Regression test for https://github.com/nitrojs/nitro/issues/2431
      it("matches paths with a query string", async () => {
        const { headers } = await callHandler({
          url: "/rules/isr-ttl?foo=bar",
        });
        expect((headers as Record<string, string>)["netlify-cdn-cache-control"]).toBe(
          "public, max-age=60, stale-while-revalidate=31536000, durable"
        );
      });

      it("forwards event.waitUntil to the Netlify context", async () => {
        const { default: handler } = (await import(resolve(ctx.outDir, "server/main.mjs"))) as {
          default: (req: Request, ctx: FunctionContext) => Promise<Response>;
        };
        const waitUntil = vi.fn();
        const res = await handler(new Request("https://example.com/wait-until"), {
          waitUntil,
        } as unknown as FunctionContext);
        expect(await res.text()).toBe("done");
        expect(waitUntil).toHaveBeenCalledWith(expect.any(Promise));
      });

      // https://github.com/nitrojs/nitro/issues/5035
      // Missing public assets now reach the function, which opts them out of
      // the immutable `cache-control` route rule of the asset dir.
      it("returns a `no-store` 404 for a missing public asset", async () => {
        const { status, headers } = await callHandler({ url: "/build/does-not-exist.js" });
        expect(status).toBe(404);
        expect((headers as Record<string, string>)["cache-control"]).toBe("no-store");
      });
    }
  );

  describe("getStaticPaths", () => {
    it("always returns `/.netlify/*`", () => {
      expect(getStaticPaths([], "/base")).toEqual(["/.netlify/*"]);
    });

    it("returns a pattern with a leading slash for each non-fallthrough non-root public asset path", () => {
      const publicAssets = [
        {
          fallthrough: true,
          baseURL: "with-fallthrough",
          dir: "with-fallthrough-dir",
          maxAge: 0,
        },
        {
          fallthrough: true,
          dir: "with-fallthrough-no-baseURL-dir",
          maxAge: 0,
        },
        {
          fallthrough: false,
          dir: "no-fallthrough-no-baseURL-dir",
          maxAge: 0,
        },
        {
          fallthrough: false,
          dir: "no-fallthrough-root-baseURL-dir",
          baseURL: "/",
          maxAge: 0,
        },
        {
          baseURL: "with-default-fallthrough",
          dir: "with-default-fallthrough-dir",
          maxAge: 0,
        },
        {
          fallthrough: false,
          baseURL: "nested/no-fallthrough",
          dir: "nested/no-fallthrough-dir",
          maxAge: 0,
        },
      ];
      expect(getStaticPaths(publicAssets, "/base")).toEqual([
        "/.netlify/*",
        "/base/with-default-fallthrough/*",
        "/base/nested/no-fallthrough/*",
      ]);
    });
    it("keeps protected prefixed assets out of CDN exclusions with a baseURL", () => {
      expect(
        getStaticPaths([{ baseURL: "private", dir: "public", maxAge: 0 }], "/base/", {
          "/private/**": { access: "internal" },
        })
      ).toEqual(["/.netlify/*"]);
    });
  });

  describe("generateNetlifyEdgeFunction", () => {
    it("inlines the edge function config with static paths excluded", async () => {
      const nitro = {
        options: {
          routeRules: {},
          baseURL: "/",
          framework: { name: "nitro", version: "3.x" },
          publicAssets: [{ baseURL: "build", dir: "build-dir", maxAge: 0 }],
        },
      } as unknown as Nitro;
      expect(await generateNetlifyEdgeFunction(nitro)).toMatchInlineSnapshot(`
        "export { default } from "./main.mjs";
        export const config = {
          name: "edge server handler",
          generator: "nitro@3.x",
          path: "/*",
          excludedPath: ["/.netlify/*","/build/*"],
          preferStatic: true,
        };"
      `);
    });
  });

  describe("static asset access", () => {
    it.each(["/", "/base/"])(
      "routes protected files through the function before the CDN with baseURL %s",
      async (baseURL) => {
        const dir = await fsp.mkdtemp(join(tmpdir(), "nitro-netlify-static-"));
        try {
          const base = baseURL === "/" ? "" : baseURL.slice(0, -1);
          await fsp.mkdir(join(dir, "private"), { recursive: true });
          await fsp.writeFile(join(dir, "private/protected.txt"), "internal");
          await fsp.writeFile(join(dir, "private/protected.txt.gz"), "compressed");
          await fsp.writeFile(join(dir, "private/reset.txt"), "public");
          await fsp.writeFile(join(dir, "public.txt"), "public");
          const nitro = {
            options: {
              baseURL,
              preset: "netlify",
              serveStatic: true,
              routeRules: {
                "/private/**": { access: "internal" },
                "/private/reset.txt": { access: false },
              },
              output: { publicDir: dir },
              framework: { name: "nitro", version: "3.x" },
              publicAssets: [],
            },
          } as unknown as Nitro;
          const config = await generateNetlifyFunction(nitro);
          expect(config).toContain("preferStatic: false");
          expect(config).toContain(`"${base}/public.txt"`);
          expect(config).toContain(`"${base}/private/reset.txt"`);
          expect(config).not.toContain(`"${base}/private/protected.txt"`);
          expect(config).not.toContain(`"${base}/private/protected.txt.gz"`);
        } finally {
          await fsp.rm(dir, { recursive: true, force: true });
        }
      }
    );

    for (const preset of ["netlify", "netlify-edge"]) {
      const generate = (nitro: Nitro) =>
        preset === "netlify" ? generateNetlifyFunction(nitro) : generateNetlifyEdgeFunction(nitro);
      it(`rejects protected public assets without a reader in ${preset} functions`, async () => {
        const dir = await fsp.mkdtemp(join(tmpdir(), "nitro-netlify-public-"));
        try {
          await fsp.mkdir(join(dir, "private"), { recursive: true });
          await fsp.writeFile(join(dir, "private/protected.txt"), "protected");
          const nitro = {
            options: {
              preset,
              serveStatic: false,
              baseURL: "/",
              routeRules: { "/private/**": { access: "internal" } },
              output: { publicDir: dir },
              framework: { name: "nitro", version: "3.x" },
              publicAssets: [],
            },
          } as unknown as Nitro;
          await expect(generate(nitro)).rejects.toThrow(/access.*public assets.*serveStatic/);
        } finally {
          await fsp.rm(dir, { recursive: true, force: true });
        }
      });
      it(`allows handler-only access rules in ${preset} functions`, async () => {
        const dir = await fsp.mkdtemp(join(tmpdir(), "nitro-netlify-handlers-"));
        try {
          await fsp.writeFile(join(dir, "favicon.ico"), "ordinary");
          const nitro = {
            options: {
              preset,
              serveStatic: false,
              baseURL: "/",
              routeRules: { "/api/private/**": { access: "internal" } },
              output: { publicDir: dir },
              framework: { name: "nitro", version: "3.x" },
              publicAssets: [],
            },
          } as unknown as Nitro;
          await expect(generate(nitro)).resolves.toContain("config = {");
        } finally {
          await fsp.rm(dir, { recursive: true, force: true });
        }
      });
    }
  });

  describe("writeConfig", () => {
    it("removes stale config.json when config is empty", async () => {
      const dir = await fsp.mkdtemp(join(tmpdir(), "nitro-netlify-config-"));
      const configPath = join(dir, "config.json");
      await fsp.writeFile(configPath, JSON.stringify({ redirects: [] }));
      await writeConfig({ options: { netlify: {} } } as unknown as Nitro, configPath);
      expect(existsSync(configPath)).toBe(false);
      await fsp.rm(dir, { recursive: true, force: true });
    });
  });
});

describe("nitro:preset:netlify-edge", async () => {
  const ctx = await setupTest("netlify-edge", {
    config: {
      minify: false,
      serveStatic: "inline",
      output: {
        serverDir: resolve(getPresetTmpDir("netlify-edge"), ".output/server"),
        publicDir: resolve(getPresetTmpDir("netlify-edge"), "dist"),
      },
    },
  });

  testBuiltinImports(ctx);

  testRouteAccess({
    fetch: async (url, opts) => {
      const { default: handler } = await import(resolve(ctx.outDir, "server/server.mjs"));
      const request = new Request(new URL(url, "https://example.com"), opts);
      const next = async (): Promise<Response> => {
        const pathname = decodeURIComponent(new URL(request.url).pathname);
        const file = await fsp
          .readFile(join(ctx.nitro!.options.output.publicDir, pathname))
          .catch(() => undefined);
        if (file) {
          return new Response(file);
        }
        return handler(request, {
          next: () => new Response(null, { status: 404 }),
        });
      };
      const res = await handler(request, {
        next,
      });
      const data = destr(await res.text());
      return { status: res.status, data, headers: res.headers };
    },
  });

  it("embeds protected asset bytes in the edge function bundle", async () => {
    const data = await ctx.nitro!.vfs.get("#nitro/virtual/public-assets-data")!.render();
    expect(data).toContain("readProtectedAsset");
    expect(data).toContain("access-assets/private/protected.txt");
    expect(data).not.toContain("protectedManifest");
    const config = await fsp.readFile(resolve(ctx.outDir, "server/server.mjs"), "utf8");
    expect(config).toContain("preferStatic: false");
  });

  it("delivers preview redirects from public assets", async () => {
    expect(
      await fsp.readFile(join(ctx.nitro!.options.output.publicDir, "_redirects"), "utf8")
    ).not.toBe("");
  });

  // Netlify Edge Functions run on Deno, which has no global `require`
  const hasDeno =
    execaSync("deno", ["--version"], { stdio: "ignore", reject: false }).exitCode === 0;
  it.runIf(hasDeno)("requires builtins from bundled CommonJS on Deno", async () => {
    const { stdout } = await execa(
      "deno",
      [
        "eval",
        `const { default: handler } = await import("./server.mjs");
        const res = await handler(new Request("http://localhost/cjs-builtins"), {});
        console.log(await res.text());`,
      ],
      { cwd: ctx.nitro!.options.output.serverDir }
    );
    expect(stdout).toBe("ok");
  });

  it.runIf(hasDeno)("forwards event.waitUntil to the Netlify context", async () => {
    const { stdout } = await execa(
      "deno",
      [
        "eval",
        `const { default: handler } = await import("./server.mjs");
        let calls = 0;
        const res = await handler(new Request("http://localhost/wait-until"), { waitUntil: () => calls++ });
        console.log(await res.text(), calls);`,
      ],
      { cwd: ctx.nitro!.options.output.serverDir }
    );
    expect(stdout).toBe("done 1");
  });
});
