import type { Nitro, NitroBuildInfo } from "nitro/types";

export interface NitroRouteTarget {
  runtime: "edge";
  /** Route patterns assigned to this build target. Unmatched handlers use the primary function. */
  routes: string[];
}

/** @internal One secondary build and its in-memory build info. */
export interface NitroRouteTargetBuild {
  nitro: Nitro;
  buildInfo?: NitroBuildInfo;
}

/** @internal Shared state for one production build and its secondary targets. */
export interface NitroRouteTargetBuilds {
  targets: Map<string, NitroRouteTargetBuild>;
  finalize: () => Promise<void>;
}
