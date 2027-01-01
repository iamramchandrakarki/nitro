import { defineRouteMeta } from "nitro";
import { defineHandler } from "nitro/h3";
import { globSideEffects } from "../_import-glob/state.ts";

defineRouteMeta({ openAPI: { description: "Import glob route" } });

const lazyMigrations = import.meta.glob<{ default: string }>(
  ["../migrations/*.ts", "../migrations/ignored.ts"],
  // Non-Vite builders additionally support exclusions.
  // @ts-ignore -- Vite's glob overloads do not expose Nitro's exclusions.
  { ignore: "../migrations/ignored.ts" }
);
const eagerFirst = import.meta.glob<string>("../migrations/first.ts", {
  eager: true,
  import: "default",
});
const namedSecond = import.meta.glob<string>("#migrations/second file.ts", {
  eager: true,
  import: "value",
});
const namespaceSecond = import.meta.glob<{
  default: string;
  value: string;
}>("#migrations/second file.ts", { import: "*" });
// @ts-ignore -- Legacy Vite 'as' syntax is supported by Nitro's non-Vite plugin.
const rawNotes = import.meta.glob("../notes/*.md", { as: "raw", eager: true });
// @ts-ignore -- Legacy Vite 'as' syntax is supported by Nitro's non-Vite plugin.
const lazyNotes = import.meta.glob("../notes/*.md", { as: "raw" });

export default defineHandler(async () => {
  const beforeLazyImports = [...globSideEffects];
  const repeatedLazyReads = await Promise.all([
    lazyMigrations["../migrations/lazy.ts"](),
    lazyMigrations["../migrations/lazy.ts"](),
  ]);
  const migrations: Record<string, string> = {};
  for (const [file, load] of Object.entries(lazyMigrations)) {
    migrations[file] = ((await load()) as { default: string }).default;
  }
  return {
    beforeLazyImports: beforeLazyImports.sort(),
    afterLazyImports: [...globSideEffects].sort(),
    lazyMigrations: Object.keys(lazyMigrations).sort(),
    migrations,
    eagerFirst,
    namedSecond,
    namespaceSecond: await namespaceSecond["/server/migrations/second file.ts"](),
    repeatedLazyDefaults: repeatedLazyReads.map(
      (module) => (module as { default: string }).default
    ),
    rawNotes,
    lazyNotes: await Promise.all(Object.values(lazyNotes).map((load) => load())),
  };
});
