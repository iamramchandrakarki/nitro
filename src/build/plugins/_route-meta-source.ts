import type { Node } from "estree";

export function isolateRouteMeta(code: string, program: any, metaNode: Node): string {
  const needed = new Set<string>();
  collectIdentifiers(metaNode, needed);

  const declarations = new Map<string, Node>();
  for (const node of program.body) {
    if (node.type === "ImportDeclaration") {
      for (const spec of node.specifiers) {
        declarations.set(spec.local.name, node);
      }
      continue;
    }
    const declaration =
      node.type === "ExportNamedDeclaration" || node.type === "ExportDefaultDeclaration"
        ? node.declaration
        : node;
    for (const name of declarationNames(declaration)) {
      declarations.set(name, node);
    }
  }

  const selected = new Set<Node>();
  const pending = [...needed];
  while (pending.length > 0) {
    const name = pending.pop()!;
    const node = declarations.get(name);
    if (!node || selected.has(node)) {
      continue;
    }
    selected.add(node);
    const names = new Set<string>();
    if (node.type === "ImportDeclaration") {
      for (const spec of node.specifiers) {
        if (needed.has(spec.local.name)) {
          collectIdentifiers(spec, names);
        }
      }
    } else {
      collectIdentifiers(node, names);
    }
    for (const identifier of names) {
      needed.add(identifier);
      pending.push(identifier);
    }
  }

  const parts: string[] = [];
  for (const node of program.body) {
    if (node.type === "ImportDeclaration") {
      addImports(parts, node, needed);
    } else if (selected.has(node)) {
      parts.push(code.slice(node.start!, node.end!));
    }
  }
  const span = metaNode as Node & { start: number; end: number };
  parts.push(`export default ${code.slice(span.start, span.end)};`);
  return parts.join("\n");
}

function addImports(parts: string[], node: any, needed: Set<string>): void {
  const specifiers = node.specifiers.filter((spec: any) => needed.has(spec.local.name));
  if (specifiers.length > 0) {
    parts.push(importDeclaration(node, specifiers));
  }
}

function importDeclaration(node: any, specifiers: any[]): string {
  const defaults: string[] = [];
  const named: string[] = [];
  for (const spec of specifiers) {
    if (spec.type === "ImportDefaultSpecifier") {
      defaults.push(spec.local.name);
    } else if (spec.type === "ImportNamespaceSpecifier") {
      defaults.push(`* as ${spec.local.name}`);
    } else {
      const imported =
        spec.imported.type === "Literal" ? JSON.stringify(spec.imported.value) : spec.imported.name;
      named.push(imported === spec.local.name ? imported : `${imported} as ${spec.local.name}`);
    }
  }
  return `import ${[...defaults, named.length > 0 ? `{ ${named.join(", ")} }` : ""].filter(Boolean).join(", ")} from ${JSON.stringify(node.source.value)};`;
}

function declarationNames(node: any): string[] {
  if (node.type === "VariableDeclaration") {
    return node.declarations.flatMap((declaration: any) => patternNames(declaration.id));
  }
  if ((node.type === "FunctionDeclaration" || node.type === "ClassDeclaration") && node.id) {
    return [node.id.name];
  }
  return [];
}

function patternNames(node: any): string[] {
  if (!node) {
    return [];
  }
  switch (node.type) {
    case "Identifier":
      return [node.name];
    case "RestElement":
    case "AssignmentPattern":
      return patternNames(node.argument ?? node.left);
    case "ArrayPattern":
      return node.elements.flatMap(patternNames);
    case "ObjectPattern":
      return node.properties.flatMap((property: any) =>
        patternNames(property.type === "RestElement" ? property.argument : property.value)
      );
  }
  return [];
}

function collectIdentifiers(node: any, out: Set<string>): void {
  if (!node || typeof node.type !== "string") {
    return;
  }
  switch (node.type) {
    case "Identifier": {
      out.add(node.name);
      return;
    }
    case "VariableDeclaration": {
      for (const declaration of node.declarations) {
        walkPattern(declaration.id, out);
        collectIdentifiers(declaration.init, out);
      }
      return;
    }
    case "FunctionDeclaration":
    case "FunctionExpression":
    case "ArrowFunctionExpression": {
      walkFunction(node, out);
      return;
    }
    case "Property": {
      if (node.computed) {
        collectIdentifiers(node.key, out);
      }
      collectIdentifiers(node.value, out);
      return;
    }
    case "MemberExpression": {
      collectIdentifiers(node.object, out);
      if (node.computed) {
        collectIdentifiers(node.property, out);
      }
      return;
    }
  }
  for (const [key, value] of Object.entries(node)) {
    if (["type", "start", "end", "loc", "range", "parent", "regex"].includes(key)) {
      continue;
    }
    if (Array.isArray(value)) {
      for (const child of value) {
        collectIdentifiers(child, out);
      }
    } else {
      collectIdentifiers(value, out);
    }
  }
}

function walkFunction(node: any, out: Set<string>): void {
  const local = new Set<string>();
  const body = new Set<string>();
  for (const param of node.params) {
    for (const name of patternNames(param)) {
      local.add(name);
    }
    collectIdentifiers(param, body);
  }
  if (node.body.type === "BlockStatement") {
    for (const statement of node.body.body) {
      for (const name of declarationNames(statement)) {
        local.add(name);
      }
      collectFunctionBody(statement, body);
    }
  } else {
    collectIdentifiers(node.body, body);
  }
  for (const name of body) {
    if (!local.has(name)) {
      out.add(name);
    }
  }
}

function collectFunctionBody(node: any, out: Set<string>): void {
  if (!node || typeof node.type !== "string") {
    return;
  }
  if (
    ["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"].includes(node.type)
  ) {
    walkFunction(node, out);
    return;
  }
  collectIdentifiers(node, out);
}

function walkPattern(node: any, out: Set<string>): void {
  if (!node) {
    return;
  }
  switch (node.type) {
    case "Identifier":
      out.add(node.name);
      break;
    case "RestElement":
    case "AssignmentPattern":
      walkPattern(node.argument ?? node.left, out);
      if (node.right) {
        collectIdentifiers(node.right, out);
      }
      break;
    case "ArrayPattern":
      for (const element of node.elements) {
        walkPattern(element, out);
      }
      break;
    case "ObjectPattern":
      for (const property of node.properties) {
        if (property.type === "RestElement") {
          walkPattern(property.argument, out);
        } else {
          if (property.computed) {
            collectIdentifiers(property.key, out);
          }
          walkPattern(property.value, out);
        }
      }
      break;
  }
}
