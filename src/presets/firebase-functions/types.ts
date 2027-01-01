import type { JsonValue } from "../../types/_utils.ts";

export interface FirebaseFunctionsHttpsOptions {
  region?: string | string[];
  invoker?: "public" | "private" | string | string[];
  secrets?: string[];
  [option: string]: JsonValue | undefined;
}

export interface FirebaseFunctionsOptions {
  /**
   * Firebase Functions Node.js runtime version.
   * @default "22"
   */
  nodeVersion?: "22" | "24";
  /**
   * Name of the HTTPS function deployed by Nitro.
   * @default "server"
   */
  serverFunctionName?: string;
  /**
   * Select one Hosting site from a multi-site configuration by its `target`.
   */
  hostingSite?: string;
  /**
   * Cloud Functions 2nd gen HTTPS options, as JSON-serializable values.
   *
   * Secret names are passed to Cloud Functions; their values are not stored in the generated config.
   */
  httpsOptions?: FirebaseFunctionsHttpsOptions;
}
