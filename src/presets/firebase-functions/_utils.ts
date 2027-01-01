import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { parseJSONC } from "confbox/jsonc";
import { dirname, join, relative } from "pathe";
import { readPackageJSON, writePackageJSON } from "pkg-types";
import type { Nitro } from "nitro/types";
import { genSafeVariableName } from "knitwork";
import { deps } from "../../utils/_deps.ts";
import { ensureDep, missingDepError } from "../../utils/dep.ts";
import { writeFile } from "../_utils/fs.ts";
import { updateHosting } from "./_hosting.ts";
import type { HostingConfig } from "./_hosting.ts";

interface FunctionsConfig {
  source?: string;
  [key: string]: unknown;
}

interface FirebaseConfig {
  functions?: FunctionsConfig | FunctionsConfig[];
  hosting?: HostingConfig | HostingConfig[];
  [key: string]: unknown;
}

export function setupFirebaseFunctions(nitro: Nitro) {
  const { serverFunctionName = "server", nodeVersion = "22" } =
    nitro.options.firebaseFunctions || {};
  if (serverFunctionName !== genSafeVariableName(serverFunctionName)) {
    throw new Error(
      `\`firebaseFunctions.serverFunctionName\` must be a valid JavaScript identifier: \`${serverFunctionName}\``
    );
  }
  if (nodeVersion !== "22" && nodeVersion !== "24") {
    throw new Error("The `firebase_functions` preset supports Node.js 22 and 24.");
  }
  nitro.options.commands.deploy = deployCommand(nitro);
  const traceDeps = (nitro.options.traceDeps ??= []);
  if (!traceDeps.includes("firebase-functions")) {
    traceDeps.push("firebase-functions");
  }
  const runtimeEntry = nitro.options.entry;
  nitro.options.entry = "#nitro-internal/virtual/firebase-functions-entry";
  nitro.options.virtual[nitro.options.entry] = () =>
    `export { server as ${serverFunctionName} } from ${JSON.stringify(runtimeEntry)};`;
  nitro.options.virtual["#nitro-internal/virtual/firebase-functions"] = () => {
    const httpsOptions = {
      invoker: "public",
      ...nitro.options.firebaseFunctions?.httpsOptions,
    };
    return [
      'export { onRequest } from "firebase-functions/v2/https";',
      `export const httpsOptions = ${JSON.stringify(httpsOptions)};`,
    ].join("\n");
  };
}

export async function writeFirebaseConfig(nitro: Nitro) {
  const configPath = join(nitro.options.rootDir, "firebase.json");
  const config: FirebaseConfig = existsSync(configPath)
    ? parseJSONC(await readFile(configPath, "utf8"))
    : {};
  const serverSource = relative(nitro.options.rootDir, nitro.options.output.serverDir);
  const removeGeneratedFunction = removeFunctionsConfig(nitro, config, serverSource);
  config.hosting = updateHosting(nitro, config.hosting, removeGeneratedFunction);
  if (!nitro.options.static) {
    await updateFunctionsPackage(nitro);
  }
  nitro.options.commands.deploy = deployCommand(nitro);
  await writeFile(configPath, JSON.stringify(config, null, 2));
}

function removeFunctionsConfig(nitro: Nitro, config: FirebaseConfig, serverSource: string) {
  if (nitro.options.static) {
    if (Array.isArray(config.functions)) {
      const remaining = config.functions.filter((functions) => functions.source !== serverSource);
      const removed = remaining.length !== config.functions.length;
      if (remaining.length) {
        config.functions = remaining;
      } else if (removed) {
        delete config.functions;
      }
      return removed;
    }
    if (config.functions?.source === serverSource) {
      delete config.functions;
      return true;
    }
    return false;
  }
  if (Array.isArray(config.functions)) {
    throw new Error("The `firebase_functions` preset does not support function codebases.");
  }
  config.functions = {
    ...config.functions,
    source: serverSource,
    runtime: `nodejs${nitro.options.firebaseFunctions?.nodeVersion || "22"}`,
  };
  return false;
}

async function updateFunctionsPackage(nitro: Nitro) {
  const path = join(nitro.options.output.serverDir, "package.json");
  const pkg = existsSync(path) ? await readPackageJSON(path) : {};
  const resolvedSDKs = Object.fromEntries(
    await Promise.all(
      (["firebase-functions", "firebase-admin"] as const).map(async (id) => {
        const packagePath = await ensureDep(depOptions(nitro, id));
        if (!packagePath) {
          throw missingDepError(depOptions(nitro, id));
        }
        const sdk = await readPackageJSON(dirname(packagePath));
        return [id, sdk.version ? `^${sdk.version}` : deps[id].version];
      })
    )
  );
  await writePackageJSON(path, {
    ...pkg,
    type: "module",
    main: "index.mjs",
    private: true,
    scripts: { ...pkg.scripts, start: "node index.mjs" },
    dependencies: Object.fromEntries(
      Object.entries({ ...pkg.dependencies, ...resolvedSDKs } as Record<string, string>)
        .filter(([name]) => name !== "fsevents")
        .sort(([a], [b]) => a.localeCompare(b))
    ),
    engines: { ...pkg.engines, node: nitro.options.firebaseFunctions?.nodeVersion || "22" },
  });
}

function deployCommand(nitro: Nitro) {
  const targets = nitro.options.static
    ? "hosting"
    : `hosting,functions:${nitro.options.firebaseFunctions?.serverFunctionName || "server"}`;
  return `npx firebase-tools deploy --only ${targets}`;
}

function depOptions(nitro: Nitro, id: "firebase-functions" | "firebase-admin", subpath?: string) {
  return {
    id: subpath ? `${id}/${subpath}` : id,
    dir: nitro.options.rootDir,
    version: deps[id].version,
    projectOnly: true,
    dev: false,
    autoInstall: nitro.options.deps?.install,
    deps: nitro.options.deps,
    reason: "Firebase Hosting with Cloud Functions 2nd gen",
  };
}
