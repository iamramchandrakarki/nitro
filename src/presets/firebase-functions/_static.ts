import { defineNitroPreset } from "../_utils/preset.ts";
import { writeFirebaseConfig } from "./_utils.ts";

export const staticCommands = {
  preview: "npx firebase-tools emulators:start --only hosting",
  start: "npx firebase-tools emulators:start --only hosting",
  deploy: "npx firebase-tools deploy --only hosting",
};

export default defineNitroPreset(
  {
    extends: "static",
    prerender: { routes: ["/"] },
    commands: staticCommands,
    hooks: {
      compiled: writeFirebaseConfig,
    },
  },
  {
    name: "firebase-functions",
    static: true,
  }
);
