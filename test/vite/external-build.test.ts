import { fileURLToPath } from "node:url";
import { rm } from "node:fs/promises";
import { resolve } from "pathe";
import { execa } from "execa";
import { describe, expect, it } from "vitest";

describe("vite: external environment builds", () => {
  it.each([
    { name: "waits for a delayed client build from a second process" },
    {
      name: "forwards a delayed second-process rejection without a partial server",
      failure: "External client fixture failed after its ready barrier.",
    },
  ])(
    "$name",
    async ({ failure }) => {
      const rootDir = fileURLToPath(new URL("./external-build-fixture", import.meta.url));
      const outputDir = resolve(rootDir, `.output-${process.env.NITRO_VITE_PKG || "vite"}`);
      await rm(outputDir, { recursive: true, force: true });
      try {
        const result = await execa(
          process.execPath,
          ["--experimental-strip-types", `${rootDir}/process.mjs`],
          {
            env: {
              NODE_ENV: "production",
              NITRO_TEST_OUTPUT_DIR: outputDir,
              NITRO_TEST_EXTERNAL_FAILURE: failure,
            },
            timeout: 55_000,
          }
        );
        expect(result.exitCode).toBe(0);
      } finally {
        await rm(outputDir, { recursive: true, force: true });
      }
    },
    60_000
  );
});
