import type { Nitro, NitroEventHandler, NitroRouteTarget } from "nitro/types";
import type { Plugin } from "rollup";
import type * as ESTree from "oxbox";
import { extname, resolve } from "pathe";
import { routesOverlap } from "rou3";
import { importOXC } from "../utils/oxc.ts";
import { matchesRouteTarget, matchingRouteTargets } from "./route-target-rules.ts";
import { prepareRouteTargets } from "./route-targets.ts";

/** Detect static per-route runtime declarations without evaluating route code. @internal */
export function routeConfig(nitro: Nitro): Plugin[] {
  const handlers = [...nitro.routing.routes.routes, ...nitro.routing.webSocketRoutes.routes]
    .flatMap((route) => route.data)
    .filter((handler) => handler.route && !handler.middleware);
  if (
    nitro.options._routeTarget ||
    !handlers.length ||
    nitro.options.dev ||
    nitro.options.static ||
    nitro.options.preset !== "vercel"
  ) {
    return [];
  }
  const byFile = new Map(handlers.map((handler) => [resolve(handler.handler), handler]));
  const declarations = nitro.options.experimental.routeTargets || {};
  const routeTargets = Object.fromEntries(
    Object.entries(declarations).map(([name, target]) => [
      name,
      { ...target, routes: [...target.routes] },
    ])
  );
  const assignedTargets = new Map<NitroEventHandler, string | undefined>();
  const unsupported = new Set<string>();

  return [
    {
      name: "nitro:route-config",
      transform: {
        async handler(code, id) {
          const handler = byFile.get(normalizeFile(id));
          if (!handler || !hasRouteConfig(code)) {
            return null;
          }
          const runtime = await readRouteRuntime(code, id);
          if (runtime === "unsupported") {
            unsupported.add(id);
            this.warn(
              `[nitro] Ignoring unsupported route runtime config in \`${id}\`. ` +
                'Use `export const config = { runtime: "edge" }` or `"nodejs"` with static string literals, ' +
                "or configure `experimental.routeTargets` explicitly."
            );
            return null;
          }
          if (runtime) {
            const existingTarget = Object.keys(declarations).find((name) =>
              matchesRouteTarget(nitro, handler, name)
            );
            if (existingTarget && runtime !== declarations[existingTarget]!.runtime) {
              throw new Error(
                `Route config \`${id}\` conflicts with target \`${existingTarget}\`. ` +
                  `Remove the \`${runtime}\` runtime declaration or the matching manual target.`
              );
            }
            assignedTargets.set(
              handler,
              existingTarget || (runtime === "edge" ? "edge" : undefined)
            );
            assertCompatibleRoutes(nitro, assignedTargets, routeTargets);
            if (runtime === "edge" && !existingTarget) {
              routeTargets.edge ||= { runtime: "edge", routes: [] };
              if (!routeTargets.edge.routes.includes(handler.route!)) {
                routeTargets.edge.routes.push(handler.route!);
              }
            }
          }
          return null;
        },
      },
      async buildEnd() {
        if (unsupported.size) {
          const conflicting = [...unsupported].filter((id) => {
            const handler = byFile.get(normalizeFile(id))!;
            return (
              matchingRouteTargets(nitro, handler).length ||
              routeTargets.edge?.routes.includes(handler.route!)
            );
          });
          if (conflicting.length) {
            throw new Error(
              `Cannot target routes with unsupported runtime config: ${conflicting.join(", ")}. ` +
                'Use a static `"edge"` or `"nodejs"` runtime literal.'
            );
          }
        }
        if (routeTargets.edge?.routes.some((route) => !declarations.edge?.routes.includes(route))) {
          await prepareRouteTargets(nitro, routeTargets);
        }
      },
    },
  ];
}

async function readRouteRuntime(code: string, id: string) {
  const { parseSync } = await importOXC();
  const { program, errors } = parseSync(id, code, {
    lang: [".jsx", ".tsx"].includes(extname(id)) ? "tsx" : "ts",
    sourceType: "module",
    showSemanticErrors: true,
  });
  if (errors.length) {
    return;
  }
  for (const statement of program.body) {
    if (
      statement.type !== "ExportNamedDeclaration" ||
      statement.declaration?.type !== "VariableDeclaration" ||
      statement.declaration.kind !== "const"
    ) {
      continue;
    }
    for (const declaration of statement.declaration.declarations) {
      if (declaration.id.type !== "Identifier" || declaration.id.name !== "config") {
        continue;
      }
      const initializer = declaration.init && unwrapExpression(declaration.init);
      if (initializer?.type !== "ObjectExpression") {
        return "unsupported" as const;
      }
      for (const property of [...initializer.properties].reverse()) {
        if (property.type !== "Property" || unsupportedProperty(property)) {
          return "unsupported" as const;
        }
        if (getPropertyName(property) !== "runtime") {
          continue;
        }
        const value = unwrapExpression(property.value);
        if (value.type === "Literal" && (value.value === "edge" || value.value === "nodejs")) {
          return value.value;
        }
        return "unsupported" as const;
      }
      return "nodejs" as const;
    }
  }
}

type ConfigProperty = ESTree.ObjectExpression["properties"][number];

function unsupportedProperty(property: ConfigProperty) {
  return (
    property.type !== "Property" ||
    property.kind !== "init" ||
    property.method ||
    (property.computed &&
      (property.key.type !== "Literal" || typeof property.key.value !== "string"))
  );
}

function getPropertyName(property: ESTree.ObjectProperty | ESTree.ObjectMethodProperty) {
  if (property.key.type === "Identifier" && !property.computed) {
    return property.key.name;
  }
  if (property.key.type === "Literal" && typeof property.key.value === "string") {
    return property.key.value;
  }
}

function unwrapExpression(expression: ESTree.Expression): ESTree.Expression {
  switch (expression.type) {
    case "TSAsExpression":
    case "TSSatisfiesExpression":
    case "TSNonNullExpression":
    case "ParenthesizedExpression": {
      return unwrapExpression(expression.expression);
    }
  }
  return expression;
}

function assertCompatibleRoutes(
  nitro: Nitro,
  assignedTargets: Map<NitroEventHandler, string | undefined>,
  targets: Record<string, NitroRouteTarget>
) {
  const matches = new Map<NitroEventHandler, string[]>();
  for (const handler of assignedTargets.keys()) {
    matches.set(handler, routePatterns(nitro, handler, targets));
  }
  for (const [handler, target] of assignedTargets) {
    for (const [other, otherTarget] of assignedTargets) {
      if (!routesOverlap(handler.route!, other.route!)) {
        continue;
      }
      for (const pattern of matches
        .get(handler)!
        .filter((pattern) => matches.get(other)!.includes(pattern))) {
        if ((target || "nodejs") !== (otherTarget || "nodejs")) {
          throw new Error(
            `Routes \`${handler.route}\` and \`${other.route}\` both match \`${pattern}\` with different runtimes. ` +
              "Use `export const config` to assign one runtime to every overlapping handler."
          );
        }
      }
    }
  }
}

function routePatterns(
  nitro: Nitro,
  handler: NitroEventHandler,
  targets: Record<string, NitroRouteTarget>
) {
  const inferred = targets.edge?.routes.includes(handler.route!) ? ["edge"] : [];
  return [...new Set([...inferred, ...matchingRouteTargets(nitro, handler)])];
}

function normalizeFile(id: string) {
  return resolve(id.split("?", 1)[0]);
}

function hasRouteConfig(code: string) {
  return /\bexport\s+const\s+config\b/.test(code);
}
