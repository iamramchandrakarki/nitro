import { readFileSync } from "node:fs";
import { isAbsolute } from "pathe";
import type { Nitro, NitroEventHandler } from "nitro/types";
import type { Plugin, RollupLog } from "rollup";
import type { Plugin as VitePlugin } from "vite";
import { viteDepPaths } from "../vite/_import.ts";
import { importOXC } from "../../utils/oxc.ts";
import { escapeRegExp } from "../../utils/regex.ts";
import { chain } from "../../utils/sync.ts";
import { isolateRouteMeta } from "./_route-meta-source.ts";

const PREFIX = "\0nitro:route-meta:";
const NOT_STATIC = Symbol("not-static");

export async function routeMeta(nitro: Nitro, opts: { sync?: boolean } = {}) {
  let oxc = await importOXC({ dir: nitro.options.rootDir, paths: viteDepPaths(nitro) });
  return {
    name: "nitro:route-meta",
    // With `nitro/vite`, the running `vite` is only known once its config is resolved
    // (Vite only runs `buildStart` of the `client` environment in dev by default)
    perEnvironmentStartEndDuringDev: true,
    async buildStart() {
      oxc = await importOXC({ dir: nitro.options.rootDir, paths: viteDepPaths(nitro) });
    },
    resolveId: {
      order: "pre",
      // eslint-disable-next-line no-control-regex
      filter: { id: /^(?!\u0000)(.+)\?meta$/ },
      handler(id, importer, resolveOpts) {
        if (id.endsWith("?meta")) {
          return chain(this.resolve(id.replace("?meta", ""), importer, resolveOpts), (resolved) =>
            resolved ? PREFIX + resolved.id : undefined
          );
        }
      },
    },
    load: {
      order: "pre",
      filter: {
        id: new RegExp(`^${escapeRegExp(PREFIX)}`),
      },
      handler(id) {
        if (id.startsWith(PREFIX)) {
          const fullPath = id.slice(PREFIX.length);
          if (isAbsolute(fullPath)) {
            return readFileSync(fullPath, "utf8");
          } else {
            return "export default undefined;";
          }
        }
      },
    },
    transform: {
      order: "pre",
      filter: {
        id: new RegExp(`^${escapeRegExp(PREFIX)}`),
      },
      handler(code: string, id: string) {
        const { parseSync, transformSync } = oxc;
        const fullPath = id.slice(PREFIX.length).replace(/\?meta$/, "");
        let meta: NitroEventHandler["meta"] | typeof NOT_STATIC | null = null;

        try {
          const transformRes = transformSync(fullPath, code, { tsconfig: false });
          if (transformRes.errors?.length > 0) {
            for (const error of transformRes.errors) {
              this.warn(error as unknown as RollupLog);
            }
            return {
              code: `export default {};`,
              map: null,
              moduleType: "js",
            };
          }

          // Not `this.parse()`, so the plugin also runs without a bundler (`builder: false`)
          const { program } = parseSync(id, transformRes.code, { lang: "js" });
          for (const node of program.body as any[]) {
            if (
              node.type === "ExpressionStatement" &&
              node.expression.type === "CallExpression" &&
              node.expression.callee.type === "Identifier" &&
              node.expression.callee.name === "defineRouteMeta" &&
              node.expression.arguments.length === 1
            ) {
              const metaNode = node.expression.arguments[0];
              meta = astToStatic(metaNode);
              if (meta !== NOT_STATIC) {
                break;
              }
              if (!nitro.options.experimental?.dynamicRouteMeta) {
                nitro.logger.warn(
                  `[handlers-meta] Cannot extract route meta for: ${fullPath}: defineRouteMeta uses a non-literal expression. Set experimental.dynamicRouteMeta to true to enable dynamic evaluation. Using empty route metadata.`
                );
                meta = {};
                break;
              }
              if (opts.sync) {
                nitro.logger.warn(
                  `[handlers-meta] Dynamic route metadata in ${fullPath} requires a bundle and is unavailable in the synchronous self-runner. Using empty route metadata.`
                );
                meta = {};
                break;
              }
              const source = isolateRouteMeta(transformRes.code, program, metaNode);
              return import("./_route-meta-evaluate.ts")
                .then(({ evaluateRouteMeta }) => evaluateRouteMeta(nitro, source, fullPath))
                .then((meta) => ({
                  code: `export default ${JSON.stringify(meta)};`,
                  map: null,
                  moduleType: "js" as const,
                }))
                .catch((error) => {
                  const message = error instanceof Error ? error.message : String(error);
                  nitro.logger.warn(
                    `[handlers-meta] Cannot evaluate defineRouteMeta in ${fullPath}: ${message}. Using empty route metadata.`
                  );
                  return {
                    code: "export default {};",
                    map: null,
                    moduleType: "js" as const,
                  };
                });
            }
          }
        } catch (error) {
          nitro.logger.warn(`[handlers-meta] Cannot extract route meta for: ${fullPath}: ${error}`);
          meta = {};
        }

        return {
          code: `export default ${JSON.stringify(meta)};`,
          map: null,
          moduleType: "js",
        };
      },
    },
  } satisfies Plugin & Pick<VitePlugin, "perEnvironmentStartEndDuringDev">;
}

function astToStatic(node: any): any {
  switch (node?.type) {
    case "ObjectExpression": {
      const obj: Record<string, any> = Object.create(null);
      for (const prop of node.properties) {
        if (prop.type !== "Property" || prop.kind !== "init" || prop.method) {
          return NOT_STATIC;
        }
        const key = prop.computed ? astToStatic(prop.key) : (prop.key.name ?? prop.key.value);
        const value = astToStatic(prop.value);
        if (
          value === NOT_STATIC ||
          (prop.computed && typeof key !== "string" && typeof key !== "number")
        ) {
          return NOT_STATIC;
        }
        obj[key] = value;
      }
      return obj;
    }
    case "ArrayExpression": {
      const array = [];
      for (const element of node.elements) {
        const value = element ? astToStatic(element) : null;
        if (value === NOT_STATIC) {
          return NOT_STATIC;
        }
        array.push(value);
      }
      return array;
    }
    case "Literal": {
      return node.regex ||
        (typeof node.value === "number" && !Number.isFinite(node.value)) ||
        typeof node.value === "bigint"
        ? NOT_STATIC
        : node.value;
    }
  }
  return NOT_STATIC;
}
