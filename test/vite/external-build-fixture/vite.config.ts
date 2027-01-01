import { defineConfig } from "vite";
import { nitro } from "nitro/vite";

const externalClient = !!process.env.NITRO_TEST_EXTERNAL_CLIENT;
const vitePackage = process.env.NITRO_VITE_PKG || "vite";

export default defineConfig({
  logLevel: "silent",
  build: { manifest: true },
  environments: {
    ssr: externalClient ? {} : { build: { rollupOptions: { input: "./entry-server.ts" } } },
  },
  plugins: [
    nitro({
      preset: "standard",
      output: { dir: process.env.NITRO_TEST_OUTPUT_DIR || ".output" },
      prepare: externalClient ? false : undefined,
      renderer: externalClient ? false : undefined,
      static: externalClient ? true : undefined,
      vite: { path: import.meta.resolve(vitePackage) },
    }),
  ],
});
