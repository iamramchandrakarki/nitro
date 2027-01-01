import type { ImportGlobFunction } from "nitro/types";

interface Migration {
  default: string;
}

declare const glob: ImportGlobFunction;

const lazyDirect: Record<string, () => Promise<Migration>> = import.meta.glob<Migration>(
  "../migrations/*.ts"
);

const eagerRaw: Record<string, string> = glob("../notes/*.md", { as: "raw", eager: true });
const lazyRaw: Record<string, () => Promise<string>> = glob("../notes/*.md", { as: "raw" });
const exclusions: Record<string, () => Promise<Migration>> = glob<Migration>(
  ["../migrations/*.ts", "../migrations/ignored.ts"],
  { ignore: "../migrations/ignored.ts" }
);
const aliased: Record<string, unknown> = glob("#migrations/second file.ts", {
  eager: true,
  import: "value",
});

void Promise.all([
  Promise.resolve(eagerRaw),
  Promise.resolve(lazyRaw),
  Promise.resolve(exclusions),
  Promise.resolve(aliased),
  Promise.resolve(lazyDirect),
]);
