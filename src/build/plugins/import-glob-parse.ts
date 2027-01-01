import type { ESTree } from "rolldown/utils";

type Node = ESTree.Node;

export interface GlobOptions {
  eager: boolean;
  import?: string;
  as?: string;
  ignore: string[];
}

export function parseGlobOptions(node: Node | undefined): GlobOptions {
  if (!node) {
    return { eager: false, ignore: [] };
  }
  if (node.type !== "ObjectExpression") {
    throw unsupported("the options must be an inline object literal");
  }
  const options: GlobOptions = { eager: false, ignore: [] };
  for (const property of node.properties) {
    if (property.type !== "Property" || property.kind !== "init" || property.computed) {
      throw unsupported("options cannot use spreads, computed properties, or methods");
    }
    const name = property.key.type === "Identifier" ? property.key.name : literal(property.key);
    if (typeof name !== "string") {
      throw unsupported("option names must be static strings or identifiers");
    }
    if (name === "eager") {
      if (property.value.type !== "Literal" || typeof property.value.value !== "boolean") {
        throw unsupported(`the ${JSON.stringify(name)} option must be a boolean literal`);
      }
      options[name] = property.value.value;
    } else if (name === "ignore") {
      options.ignore = strings(property.value, "ignore patterns");
    } else if (name === "import" || name === "as") {
      const value = literal(property.value);
      if (typeof value !== "string") {
        throw unsupported(`the ${JSON.stringify(name)} option must be a string literal`);
      }
      options[name] = value;
    } else {
      throw unsupported(`the ${JSON.stringify(name)} option is not supported yet`);
    }
  }
  if (options.as && options.as !== "raw") {
    throw unsupported(`as: ${JSON.stringify(options.as)} is not supported; use as: "raw"`);
  }
  if (options.as && options.import) {
    throw unsupported(`as cannot be combined with import; use as: "raw" without import`);
  }
  return options;
}

export function parseGlobPatterns(node: Node | undefined): string[] {
  if (!node) {
    throw unsupported("a string or an inline array of strings is required");
  }
  return strings(node, "glob patterns");
}

export function unsupported(reason: string, code?: string): Error {
  return new Error(
    `Unsupported import.meta.glob${code ? ` call ${JSON.stringify(code)}` : ""}: ${reason}. ` +
      `Use literal relative or aliased globs with static options.`
  );
}

function strings(node: Node, label: string): string[] {
  if (node.type === "Literal") {
    const value = literal(node);
    if (typeof value !== "string") {
      throw unsupported(`${label} must be static strings`);
    }
    return [value];
  }
  if (node.type !== "ArrayExpression") {
    throw unsupported(`${label} must be a string or an inline array of strings`);
  }
  return node.elements.map((element) => {
    if (!element) {
      throw unsupported(`${label} cannot contain holes`);
    }
    const value = literal(element);
    if (typeof value !== "string") {
      throw unsupported(`${label} cannot contain spreads, variables, templates, or expressions`);
    }
    return value;
  });
}

function literal(node: Node): string | number | boolean | bigint | RegExp | null | undefined {
  return node.type === "Literal" ? node.value : undefined;
}
