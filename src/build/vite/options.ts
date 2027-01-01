/** Options scoped to Nitro's Vite integration. */
export interface NitroViteOptions {
  /**
   * Control the `nitro:prepare` build hook. Defaults to `true`.
   *
   * Set to `false` only in a client-only second process that must not clean
   * shared Nitro output again.
   *
   * @experimental
   */
  prepare?: boolean;
}
