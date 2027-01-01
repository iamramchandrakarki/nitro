import type { NitroOptions } from "./config.ts";

type GlobModule = Record<string, unknown>;
type LazyGlob<Module> = Record<string, () => Promise<Module>>;
type EagerGlob<Module> = Record<string, Module>;

export interface NitroImportMeta {
  glob?: ImportGlobFunction;
  dev?: boolean;
  envName?: string;
  preset?: NitroOptions["preset"];
  prerender?: boolean;
  nitro?: boolean;
  server?: boolean;
  client?: boolean;
  baseURL?: string;
  runtimeConfig?: Record<string, any>;
  _asyncContext?: boolean;
  _tasks?: boolean;
  _websocket?: boolean;
}

export interface ImportGlobFunction {
  <M = GlobModule>(glob: string | readonly string[]): LazyGlob<M>;
  <M = GlobModule>(
    glob: string | readonly string[],
    options: { eager?: false; ignore?: string | readonly string[] }
  ): LazyGlob<M>;
  <M = GlobModule>(
    glob: string | readonly string[],
    options: { eager: true; import?: "*"; ignore?: string | readonly string[] }
  ): EagerGlob<M>;
  <M = GlobModule>(
    glob: string | readonly string[],
    options: { eager?: false; import: "*"; ignore?: string | readonly string[] }
  ): LazyGlob<M>;
  <T = unknown>(
    glob: string | readonly string[],
    options: { eager: true; import: string; ignore?: string | readonly string[] }
  ): EagerGlob<T>;
  <T = unknown>(
    glob: string | readonly string[],
    options: { eager?: false; import: string; ignore?: string | readonly string[] }
  ): LazyGlob<T>;
  (
    glob: string | readonly string[],
    options: { eager: true; as: "raw"; ignore?: string | readonly string[] }
  ): EagerGlob<string>;
  (
    glob: string | readonly string[],
    options: { eager?: false; as: "raw"; ignore?: string | readonly string[] }
  ): LazyGlob<string>;
}

declare global {
  interface ImportMeta extends NitroImportMeta {}
}

// eslint-disable-next-line unicorn/require-module-specifiers
export type {};
