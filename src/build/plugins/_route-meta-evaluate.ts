import { builtinModules } from "node:module";
import type { Nitro } from "nitro/types";
import type { InputOptions, Plugin, RolldownBuild } from "rolldown";
import { parseSync } from "oxc-parser";
import { importDep } from "../../utils/dep.ts";
import { tsconfigPaths } from "./tsconfig-paths.ts";

const EVALUATION_TIMEOUT = 1000;
const VIRTUAL_ID = "\0nitro:route-meta-evaluation";
const builtins = new Set(builtinModules.flatMap((id) => [id, `node:${id}`]));
const ROUTE_META_VALIDATOR = `(function validateRouteMeta(value, path, objectPrototype, arrayPrototype, ancestors) {
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return value;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new TypeError(\`Non-finite number at \${path} in route metadata.\`);
    }
    return value;
  }
  if (typeof value !== "object") {
    throw new TypeError(\`Non-serializable \${typeof value} at \${path} in route metadata.\`);
  }
  const prototype = Object.getPrototypeOf(value);
  const array = Array.isArray(value);
  if (prototype !== (array ? arrayPrototype : objectPrototype) && prototype !== null) {
    throw new TypeError(\`Non-plain object at \${path} in route metadata.\`);
  }
  if (ancestors.has(value)) {
    throw new TypeError(\`Circular reference at \${path} in route metadata.\`);
  }
  ancestors.add(value);
  try {
    const keys = array
      ? Array.from({ length: value.length }, (_, index) => index.toString())
      : Object.keys(value);
    for (const key of keys) {
      const propertyPath = array ? \`\${path}[\${key}]\` : \`\${path}.\${key}\`;
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor) {
        continue;
      }
      if ("get" in descriptor || "set" in descriptor) {
        throw new TypeError(\`Side-effectful accessor at \${propertyPath} in route metadata.\`);
      }
      validateRouteMeta(
        descriptor.value,
        propertyPath,
        objectPrototype,
        arrayPrototype,
        ancestors
      );
    }
    if (!array) {
      for (const symbol of Object.getOwnPropertySymbols(value)) {
        if (Object.getOwnPropertyDescriptor(value, symbol)?.enumerable) {
          throw new TypeError(\`Non-serializable symbol key at \${path} in route metadata.\`);
        }
      }
    }
    return value;
  } finally {
    ancestors.delete(value);
  }
})`;

export async function evaluateRouteMeta(
  nitro: Nitro,
  source: string,
  route: string
): Promise<unknown> {
  let bundle: RolldownBuild | undefined;
  try {
    const { rolldown } = await importDep<typeof import("rolldown")>({
      id: "rolldown",
      dir: nitro.options.rootDir,
      deps: nitro.options.deps,
      reason: "dynamic route metadata evaluation",
    });
    bundle = await rolldown({
      input: VIRTUAL_ID,
      cwd: nitro.options.rootDir,
      platform: "neutral",
      plugins: [
        ...(nitro.options.typescript.tsConfig
          ? [tsconfigPaths(nitro, {})].filter((plugin) => plugin !== undefined)
          : []),
        evaluationPlugin(source, route),
      ],
      treeshake: { moduleSideEffects: false },
    } satisfies InputOptions);
    const { output } = await bundle.generate({
      format: "iife",
      name: "__nitroRouteMeta",
      exports: "named",
      codeSplitting: false,
    });
    const code = output.find((chunk) => chunk.type === "chunk")?.code;
    if (!code) {
      throw new Error("No metadata module was generated.");
    }
    const { createContext, runInNewContext } = await import("node:vm");
    const context = createContext(Object.create(null), {
      codeGeneration: { strings: false, wasm: false },
    });
    const json = runInNewContext(
      `JSON.stringify((function (validate, objectPrototype, arrayPrototype) {
        ${code}
        if (
          typeof __nitroRouteMeta.default !== "object" ||
          __nitroRouteMeta.default === null ||
          Array.isArray(__nitroRouteMeta.default)
        ) {
          throw new TypeError("Route metadata must evaluate to an object.");
        }
        return validate(__nitroRouteMeta.default, "$", objectPrototype, arrayPrototype, new Set());
      })(${ROUTE_META_VALIDATOR}, Object.prototype, Array.prototype))`,
      context,
      { timeout: EVALUATION_TIMEOUT }
    );
    return JSON.parse(json);
  } finally {
    await bundle?.close();
  }
}

function evaluationPlugin(source: string, route: string): Plugin {
  return {
    name: "nitro:route-meta-evaluation",
    async resolveId(id, importer, options) {
      if (id === VIRTUAL_ID) {
        return VIRTUAL_ID;
      }
      if (builtins.has(id)) {
        throw new Error(
          `Node.js built-in ${JSON.stringify(id)} is unavailable during route metadata evaluation. Use a JSON-serializable schema factory without Node, network, or other side effects.`
        );
      }
      if (id.startsWith("#nitro/") || id.startsWith("nitro:")) {
        throw new Error(
          `Virtual import ${JSON.stringify(id)} is unavailable during route metadata evaluation. Keep metadata schemas independent from the Nitro runtime.`
        );
      }
      if (importer) {
        return this.resolve(id, importer === VIRTUAL_ID ? route : importer, options);
      }
    },
    load(id) {
      if (id === VIRTUAL_ID) {
        return source;
      }
    },
    transform(code, id) {
      if (id !== VIRTUAL_ID && !/\.[cm]?[jt]sx?$/.test(id.split("?")[0])) {
        return;
      }
      const { program } = parseSync(id, code);
      const edits: { start: number; end: number; text: string }[] = [];
      for (const node of program.body as any[]) {
        rejectDynamicImport(node, route);
        collectMetadataEdits(node, edits);
      }
      if (edits.length > 0) {
        return { code: applyEdits(code, edits), map: null };
      }
    },
  };
}

function collectMetadataEdits(
  node: any,
  edits: { start: number; end: number; text: string }[]
): void {
  if (!node || typeof node.type !== "string") {
    return;
  }
  if (node.type.startsWith("Export")) {
    collectMetadataEdits(node.declaration, edits);
    return;
  }
  if (node.type === "VariableDeclaration") {
    for (const declaration of node.declarations) {
      collectMetadataEdits(declaration.init, edits);
    }
    return;
  }
  if (node.type === "ExpressionStatement") {
    collectMetadataEdits(node.expression, edits);
    return;
  }
  if (["CallExpression", "NewExpression", "TaggedTemplateExpression"].includes(node.type)) {
    edits.push({ start: node.start, end: node.start, text: "/*@__PURE__*/ " });
  }
}

function rejectDynamicImport(node: any, route: string): void {
  if (!node || typeof node.type !== "string") {
    return;
  }
  if (node.type === "ImportExpression") {
    throw new Error(
      `Dynamic import in ${route} is unavailable during route metadata evaluation. Use static imports of JSON-serializable schema helpers.`
    );
  }
  for (const [key, value] of Object.entries(node)) {
    if (["type", "start", "end", "loc", "range", "parent", "regex"].includes(key)) {
      continue;
    }
    if (Array.isArray(value)) {
      for (const child of value) {
        rejectDynamicImport(child, route);
      }
    } else {
      rejectDynamicImport(value, route);
    }
  }
}

function applyEdits(code: string, edits: { start: number; end: number; text: string }[]): string {
  let result = "";
  let offset = 0;
  for (const edit of edits.sort((a, b) => a.start - b.start)) {
    result += code.slice(offset, edit.start) + edit.text;
    offset = edit.end;
  }
  return result + code.slice(offset);
}
