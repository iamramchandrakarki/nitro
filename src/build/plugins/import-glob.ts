import type { ESTree } from "rolldown/utils";
import type { Nitro } from "nitro/types";
import type { Plugin as RollupPlugin } from "rollup";
import MagicString from "magic-string";
import { importOXC, walkAST } from "../../utils/oxc.ts";
import type { GlobOptions } from "./import-glob-parse.ts";
import { parseGlobOptions, parseGlobPatterns, unsupported } from "./import-glob-parse.ts";
import { resolveGlobFiles, toImportPath } from "./import-glob-paths.ts";

export async function importGlob(nitro: Nitro): Promise<RollupPlugin> {
  if (nitro.options.builder === "vite") {
    return { name: "nitro:import-glob" };
  }
  const oxc = await importOXC({ dir: nitro.options.rootDir, paths: nitro.options.deps?.paths });
  return {
    name: "nitro:import-glob",
    transform: {
      filter: {
        id: { include: [/\.[cm]?[jt]sx?(?:$|\?)/], exclude: [/\?raw(?:&|$)/] },
        code: /import\s*\.\s*meta(?:\s*\.\s*glob|\s*\[\s*["'`]glob["'`]\s*\])/,
      },
      handler(code, id) {
        const filename = id.split("?", 1)[0]!;
        if (!filename || filename.startsWith("\0")) {
          return;
        }
        const { program, errors } = oxc.parseSync(filename, code, {
          sourceType: "module",
          lang: filename.endsWith(".tsx") ? "tsx" : /\.[cm]?ts$/.test(filename) ? "ts" : undefined,
        });
        if (errors.length) {
          return;
        }
        const members = new Set<ESTree.MemberExpression>();
        const calls: ESTree.CallExpression[] = [];
        walkAST<ESTree.Node>(program, (node) => {
          if (node.type === "MemberExpression" && isImportMetaGlob(node)) {
            members.add(node);
          } else if (node.type === "CallExpression") {
            calls.push(node);
          }
        });
        if (!members.size) {
          return;
        }
        const transformed: { code: string; declarations: string[]; start: number; end: number }[] =
          [];
        const transformedCalls = new Set<ESTree.CallExpression>();
        for (const call of calls.sort((a, b) => a.start - b.start)) {
          const callee =
            call.callee.type === "ChainExpression" ? call.callee.expression : call.callee;
          if (callee.type !== "MemberExpression" || !members.has(callee)) {
            continue;
          }
          if (callee.optional) {
            throw unsupported("optional member access is not supported");
          }
          if (call.optional) {
            throw unsupported(
              "optional calls are not supported; call import.meta.glob(...) directly"
            );
          }
          if (call.arguments.length > 2) {
            throw unsupported("expected one or two arguments", code.slice(call.start, call.end));
          }
          const patterns = parseGlobPatterns(call.arguments[0]);
          const options = parseGlobOptions(call.arguments[1]);
          if (
            options.import &&
            options.import !== "*" &&
            !/^[$A-Z_a-z][$\w]*$/.test(options.import)
          ) {
            throw unsupported(
              `the named import ${JSON.stringify(options.import)} is not a valid identifier`
            );
          }
          const resolved = resolveGlobFiles(nitro, filename, patterns, options.ignore);
          const declarations: string[] = [];
          const files = new Map<string, { key: string; module: string }>();
          resolved.forEach(({ files: matches, watchDir }) => {
            this.addWatchFile(watchDir);
            for (const { file, key } of matches) {
              this.addWatchFile(file);
              if (!files.has(file)) {
                const importPath = toImportPath(filename, file);
                const module = importModule(
                  declarations,
                  transformed.length,
                  files.size,
                  importPath,
                  options
                );
                files.set(file, {
                  key,
                  module: module || `() => import(${JSON.stringify(importPath)})`,
                });
              }
            }
          });
          const entries = [...files.values()]
            .map(({ key, module }) => `${JSON.stringify(key)}: ${module}`)
            .join(", ");
          transformed.push({
            code: `({ ${entries} })`,
            declarations,
            start: call.start,
            end: call.end,
          });
          transformedCalls.add(call);
        }
        for (const member of members) {
          if (!calls.some((call) => call.callee === member && transformedCalls.has(call))) {
            throw unsupported(
              "only direct calls are supported",
              code.slice(member.start, member.end)
            );
          }
        }
        const s = new MagicString(code);
        const declarations: string[] = [];
        transformed.forEach((transform) => {
          s.overwrite(transform.start, transform.end, transform.code);
          declarations.push(...transform.declarations);
        });
        if (declarations.length) {
          s.prependLeft(importOffset(program), declarations.map((line) => `${line}\n`).join(""));
        }
        const globMeta = this.meta;
        return { code: s.toString(), map: s.generateMap({ hires: true }), meta: globMeta };
      },
    },
  };
}

function importModule(
  declarations: string[],
  callIndex: number,
  fileIndex: number,
  file: string,
  options: GlobOptions
): string {
  const name = `__nitro_glob_${callIndex}_${fileIndex}`;
  const source = JSON.stringify(options.as === "raw" ? `text:${file}` : file);
  if (options.eager) {
    declarations.push(
      options.as
        ? `import ${name} from ${source};`
        : !options.import || options.import === "*"
          ? `import * as ${name} from ${source};`
          : options.import === "default"
            ? `import ${name} from ${source};`
            : `import { ${options.import} as ${name} } from ${source};`
    );
    return name;
  }
  return (options.import && options.import !== "*") || options.as
    ? `() => import(${source}).then((__m) => __m[${JSON.stringify(options.import || "default")}])`
    : `() => import(${source})`;
}

function isImportMetaGlob(node: ESTree.MemberExpression): boolean {
  if (
    node.object.type !== "MetaProperty" ||
    node.object.meta.name !== "import" ||
    node.object.property.type !== "Identifier" ||
    node.object.property.name !== "meta"
  ) {
    return false;
  }
  if (isStaticGlobName(node.property)) {
    return true;
  }
  if (node.computed) {
    throw unsupported("the glob property cannot be dynamically computed");
  }
  return node.property.type === "Identifier" && node.property.name === "glob";
}

function isStaticGlobName(node: ESTree.Node): boolean {
  return (
    (node.type === "Literal" && node.value === "glob") ||
    (node.type === "TemplateLiteral" &&
      node.expressions.length === 0 &&
      node.quasis.length === 1 &&
      node.quasis[0]!.value.cooked === "glob")
  );
}

function importOffset(program: ESTree.Program): number {
  const firstCode = program.body.find(
    (node) => !(node.type === "ExpressionStatement" && node.directive)
  );
  return firstCode?.start || program.hashbang?.end || 0;
}
