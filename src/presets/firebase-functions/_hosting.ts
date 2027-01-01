import type { Nitro } from "nitro/types";
import { relative } from "pathe";

export interface HostingConfig {
  target?: string;
  public?: string;
  cleanUrls?: boolean;
  rewrites?: { source: string; [key: string]: unknown }[];
  [key: string]: unknown;
}

export function updateHosting(
  nitro: Nitro,
  hostingConfig: HostingConfig | HostingConfig[] | undefined,
  removeRewrite: boolean
): HostingConfig | HostingConfig[] {
  const hostingSite = nitro.options.firebaseFunctions?.hostingSite;
  if (!hostingConfig) {
    const hosting: HostingConfig = hostingSite ? { target: hostingSite } : {};
    updateHostingSite(nitro, hosting, removeRewrite);
    return hosting;
  }
  const hostings = Array.isArray(hostingConfig) ? hostingConfig : [hostingConfig];
  const selected = hostingSite
    ? hostings.filter((hosting) => hosting.target === hostingSite)
    : hostings;
  if (selected.length !== 1 || (hostings.length > 1 && !hostingSite)) {
    throw new Error(
      hostingSite
        ? `The \`firebase_functions\` preset requires exactly one Hosting site with target \`${hostingSite}\` in \`firebase.json\`.`
        : "The `firebase_functions` preset requires one Hosting site. Set `firebaseFunctions.hostingSite` to select a multi-site target."
    );
  }
  updateHostingSite(nitro, selected[0]!, removeRewrite);
  return hostingConfig;
}

function updateHostingSite(nitro: Nitro, hosting: HostingConfig, removeRewrite: boolean) {
  hosting.public = relative(nitro.options.rootDir, nitro.options.output.publicDir);
  hosting.cleanUrls ??= true;
  const rewrites = (hosting.rewrites ??= []);
  const name = nitro.options.firebaseFunctions?.serverFunctionName || "server";
  const generated = rewrites.filter(
    (rewrite) => rewrite.source === "**" && rewriteFunctionId(rewrite) === name
  );
  if (generated.length > 1) {
    throw new Error(`Multiple catch-all Hosting rewrites target the \`${name}\` function.`);
  }
  if (nitro.options.static) {
    if (removeRewrite && generated[0]) {
      rewrites.splice(rewrites.indexOf(generated[0]), 1);
    }
  } else {
    const conflicting = rewrites.find(
      (rewrite) => rewrite.source === "**" && "function" in rewrite && !generated.includes(rewrite)
    );
    if (conflicting) {
      throw new Error(
        "A catch-all Hosting rewrite already targets another function. Remove it or configure the Nitro function explicitly."
      );
    }
    const rewrite = {
      ...generated[0],
      source: "**",
      function: name,
    };
    if (generated[0]) {
      rewrites[rewrites.indexOf(generated[0])] = rewrite;
    } else {
      rewrites.push(rewrite);
    }
  }
  if (!rewrites.length) {
    delete hosting.rewrites;
  }
}

function rewriteFunctionId(rewrite: NonNullable<HostingConfig["rewrites"]>[number]) {
  return typeof rewrite.function === "string"
    ? rewrite.function
    : (rewrite.function as { functionId?: string } | undefined)?.functionId;
}
