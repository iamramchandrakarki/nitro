import "#nitro/virtual/polyfills";
import { toNodeHandler } from "h3/node";
import { useNitroApp } from "nitro/app";
import { httpsOptions, onRequest } from "#nitro-internal/virtual/firebase-functions";

const nitroApp = useNitroApp();
const handler = toNodeHandler(nitroApp.h3 as unknown as Parameters<typeof toNodeHandler>[0]);

export const server = onRequest(httpsOptions, async (request, response) => {
  await handler(request, response);
});
