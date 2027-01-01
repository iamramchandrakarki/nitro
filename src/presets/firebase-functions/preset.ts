import { defineNitroPreset } from "../_utils/preset.ts";
import type { Nitro } from "nitro/types";
import { staticCommands } from "./_static.ts";
import { setupFirebaseFunctions, writeFirebaseConfig } from "./_utils.ts";
import firebaseFunctionsStatic from "./_static.ts";

export type { FirebaseFunctionsOptions as PresetOptions } from "./types.ts";

const firebaseFunctions = defineNitroPreset(
  {
    extends: "node-server",
    entry: "./firebase-functions/runtime/https",
    commands: {
      preview: "npx firebase-tools emulators:start --only functions,hosting",
      start: "npx firebase-tools emulators:start --only functions,hosting",
      deploy: "npx firebase-tools deploy --only hosting,functions:server",
    },
    hooks: {
      "build:before": (nitro: Nitro) => {
        if (!nitro.options.static) {
          setupFirebaseFunctions(nitro);
          return;
        }
        nitro.options.serveStatic = true;
        nitro.options.prerender.routes ||= [];
        if (nitro.options._config.prerender?.crawlLinks === undefined) {
          nitro.options.prerender.crawlLinks = true;
        }
        if (!nitro.options.prerender.routes.includes("/")) {
          nitro.options.prerender.routes.unshift("/");
        }
        Object.assign(nitro.options.commands, staticCommands);
      },
      compiled: writeFirebaseConfig,
    },
  },
  {
    name: "firebase-functions",
  }
);

export default [firebaseFunctions, firebaseFunctionsStatic] as const;
