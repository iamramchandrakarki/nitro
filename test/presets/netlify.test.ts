import { existsSync, promises as fsp } from "node:fs";
import { tmpdir } from "node:os";
import type { Context as FunctionContext } from "@netlify/functions";
import { execa, execaSync } from "execa";
import { destr } from "destr";
import { join, resolve } from "pathe";
import { describe, expect, it, vi } from "vitest";
import type { Nitro } from "nitro/types";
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
          "/access-assets/* /access-assets/:splat 200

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
        expect(excludedPath).not.toContain("/access-internal.txt");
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
    it("inlines the edge function config with static paths excluded", () => {
      const nitro = {
        options: {
          baseURL: "/",
          framework: { name: "nitro", version: "3.x" },
          publicAssets: [{ baseURL: "build", dir: "build-dir", maxAge: 0 }],
        },
      } as unknown as Nitro;
      expect(generateNetlifyEdgeFunction(nitro)).toMatchInlineSnapshot(`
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

  describe("serveStatic disabled", () => {
    it.each(["/", "/base/"])(
      "routes protected files through the function before the CDN with baseURL %s",
      async (baseURL) => {
        const dir = await fsp.mkdtemp(join(tmpdir(), "nitro-netlify-no-static-"));
        try {
          const base = baseURL === "/" ? "" : baseURL.slice(0, -1);
          await fsp.mkdir(join(dir, "private"), { recursive: true });
          await fsp.writeFile(join(dir, "private/protected.txt"), "internal");
          await fsp.writeFile(join(dir, "private/reset.txt"), "public");
          await fsp.writeFile(join(dir, "public.txt"), "public");
          const nitro = {
            options: {
              baseURL,
              preset: "netlify",
              serveStatic: false,
              routeRules: {
                "/private/**": { access: "internal" },
                "/private/reset.txt": { access: false },
              },
              framework: { name: "nitro", version: "3.x" },
              output: { publicDir: dir },
            },
          } as unknown as Nitro;
          const config = await generateNetlifyFunction(nitro);
          expect(config).toContain("preferStatic: false");
          expect(config).toContain(`"${base}/public.txt"`);
          expect(config).toContain(`"${base}/private/reset.txt"`);
          expect(config).not.toContain(`"${base}/private/protected.txt"`);
        } finally {
          await fsp.rm(dir, { recursive: true, force: true });
        }
      }
    );

    it("does not bypass the edge function for existing protected files", () => {
      const nitro = {
        options: {
          baseURL: "/",
          preset: "netlify-edge",
          serveStatic: false,
          routeRules: { "/private/**": { access: "internal" } },
          framework: { name: "nitro", version: "3.x" },
          publicAssets: [],
        },
      } as unknown as Nitro;
      expect(generateNetlifyEdgeFunction(nitro)).toContain("preferStatic: false");
    });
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
