import type { Nitro } from "nitro/types";
import { globSync } from "tinyglobby";
import { dirname, isAbsolute, normalize, relative, resolve, win32 } from "pathe";
import { unsupported } from "./import-glob-parse.ts";

export interface ResolvedGlob {
  files: { file: string; key: string }[];
  watchDir: string;
}

export function resolveGlobFiles(
  nitro: Nitro,
  importer: string,
  patterns: string[],
  ignore: string[]
): ResolvedGlob[] {
  const ignorePatterns = normalizeIgnorePatterns(nitro, importer, ignore);
  return patterns.map((pattern) => {
    const { cwd, glob } = resolveGlob(nitro, importer, pattern);
    const magicIndex = glob.search(/[!*?[\]{}()]/);
    const paths = win32.isAbsolute(cwd) ? win32 : { dirname, resolve };
    const watchDir = paths.resolve(
      cwd,
      magicIndex === -1
        ? paths.dirname(glob)
        : glob.slice(0, magicIndex).replace(/[^/]*$/, "") || "."
    );
    return {
      files: globSync(glob, {
        absolute: true,
        cwd,
        dot: true,
        ignore: ignorePatterns,
        onlyFiles: true,
      })
        .filter((file) => normalize(file) !== normalize(importer))
        .map((file) => ({
          file,
          key: pattern.startsWith(".")
            ? toImportPath(importer, file)
            : toRootPath(nitro.options.rootDir, file),
        }))
        .sort((a, b) => a.file.localeCompare(b.file)),
      watchDir,
    };
  });
}

export function toImportPath(importer: string, file: string): string {
  const paths = win32.isAbsolute(importer) ? win32 : { dirname, relative };
  const importerDir = paths.dirname(importer);
  let path = paths.relative(importerDir, file).replaceAll("\\", "/");
  if (!path.startsWith(".") && !isAbsolute(path)) {
    path = `./${path}`;
  }
  return path;
}

function resolveGlob(
  nitro: Nitro,
  importer: string,
  pattern: string
): { cwd: string; glob: string } {
  if (pattern.includes("\\")) {
    throw unsupported("glob paths must always use POSIX / separators, not backslashes");
  }
  const alias = Object.keys(nitro.options.alias)
    .filter(
      (name) => pattern === name || pattern.startsWith(name.endsWith("/") ? name : `${name}/`)
    )
    .sort((a, b) => b.length - a.length)[0];
  if (alias) {
    return {
      cwd: nitro.options.rootDir,
      glob:
        resolve(nitro.options.rootDir, nitro.options.alias[alias]) + pattern.slice(alias.length),
    };
  }
  if (pattern.startsWith("/")) {
    return { cwd: nitro.options.rootDir, glob: `.${pattern}` };
  }
  if (pattern.startsWith(".") || isAbsolute(pattern)) {
    if (win32.isAbsolute(importer)) {
      return { cwd: win32.dirname(importer), glob: pattern };
    }
    return { cwd: dirname(importer), glob: pattern };
  }
  throw unsupported(
    `glob ${JSON.stringify(pattern)} must start with ./, ../, /, a Windows drive, or a configured alias`
  );
}

function toRootPath(root: string, file: string): string {
  const paths = win32.isAbsolute(root) && win32.isAbsolute(file) ? win32 : { relative };
  const path = paths.relative(root, file).replaceAll("\\", "/");
  return path.startsWith(".") ? path : `/${path}`;
}

function normalizeIgnorePatterns(nitro: Nitro, importer: string, ignore: string[]): string[] {
  return ignore.map((pattern) => {
    const { cwd, glob } = resolveGlob(nitro, importer, pattern);
    const paths = win32.isAbsolute(cwd) ? win32 : { resolve };
    return paths.resolve(cwd, glob);
  });
}
