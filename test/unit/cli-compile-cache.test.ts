import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import { execa } from "execa";
import { join } from "pathe";
import { afterEach, describe, expect, it } from "vitest";

const cli = fileURLToPath(new URL("../../dist/cli/index.mjs", import.meta.url));
const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { force: true, recursive: true })));
});

describe("CLI compile cache", () => {
  it("enables and flushes the cache with one exit listener", async () => {
    const dir = await makeTempDir();
    const { audit, result } = await runCLI(dir);

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("USAGE");
    expect(result.stderr).toBe("");
    expect(await cacheFiles(join(dir, "node-compile-cache"))).not.toHaveLength(0);
    expect(audit.exitListeners).toBe(1);
  });

  it("honors NODE_DISABLE_COMPILE_CACHE without an exit listener", async () => {
    const dir = await makeTempDir();
    const { audit, result } = await runCLI(dir, { NODE_DISABLE_COMPILE_CACHE: "1" });

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("USAGE");
    expect(result.stderr).toBe("");
    expect(await cacheFiles(join(dir, "node-compile-cache"))).toHaveLength(0);
    expect(audit.exitListeners).toBe(0);
  });

  it("uses an explicit NODE_COMPILE_CACHE directory", async () => {
    const dir = await makeTempDir();
    const cacheDir = join(dir, "user-cache");
    const { audit, result } = await runCLI(dir, { NODE_COMPILE_CACHE: cacheDir });

    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    expect(await cacheFiles(cacheDir)).not.toHaveLength(0);
    expect(await cacheFiles(join(dir, "node-compile-cache"))).toHaveLength(0);
    expect(audit.exitListeners).toBe(1);
  });

  it("reports cache enable failures without failing the command", async () => {
    const dir = await makeTempDir();
    const file = join(dir, "not-a-directory");
    await writeFile(file, "");
    const { audit, result } = await runCLI(dir, {
      NODE_COMPILE_CACHE: join(file, "cache"),
    });

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("USAGE");
    expect(result.stderr).toContain("Could not enable Nitro CLI compile cache:");
    expect(audit.exitListeners).toBe(0);
  });
});

async function makeTempDir() {
  const dir = await mkdtemp(join(tmpdir(), "nitro-cli-cache-"));
  tempDirs.push(dir);
  return dir;
}

async function runCLI(dir: string, env: NodeJS.ProcessEnv = {}) {
  const auditFile = join(dir, "audit.json");
  const observerFile = join(dir, "observer.mjs");
  await writeFile(
    observerFile,
    `import { writeFileSync } from "node:fs";
let exitListeners = 0;
const once = process.once;
process.once = function (event, ...args) {
  if (event === "exit") exitListeners++;
  return once.call(this, event, ...args);
};
process.on("exit", () => {
  writeFileSync(process.env.NITRO_TEST_CACHE_AUDIT, JSON.stringify({ exitListeners }));
});
`
  );
  const baseEnv = { ...process.env };
  delete baseEnv.NODE_COMPILE_CACHE;
  delete baseEnv.NODE_DISABLE_COMPILE_CACHE;
  const result = await execa(process.execPath, [cli, "--help"], {
    env: {
      ...baseEnv,
      ...env,
      NODE_OPTIONS: `--import=${pathToFileURL(observerFile).href}`,
      NITRO_TEST_CACHE_AUDIT: auditFile,
      TMPDIR: dir,
    },
    reject: false,
  });
  const audit = JSON.parse(await readFile(auditFile, "utf8"));
  return { audit, result };
}

async function cacheFiles(dir: string) {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true }).catch((error) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  return entries.filter((entry) => entry.isFile());
}
