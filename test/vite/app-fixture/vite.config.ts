import { defineConfig } from "vite";
import { fileURLToPath } from "node:url";
import { nitro } from "nitro/vite";

export default defineConfig({
  plugins: [
    nitro({
      serverDir: "./",
      alias: {
        "#native-glob": fileURLToPath(new URL("./migrations", import.meta.url)),
      },
      buildPlugins: [
        {
          name: "fixture:virtual",
          resolveId: {
            filter: { id: /^virtual:build-plugin$/ },
            handler: (id) => `\0${id}`,
          },
          load: {
            filter: { id: /^\0virtual:build-plugin$/ },
            handler: () => `export default "Hello from build plugin!"`,
          },
        },
      ],
    }),
  ],
});
