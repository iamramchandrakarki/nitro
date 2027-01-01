import { handleCallback, send } from "@vercel/queue";
import { defineHandler, HTTPError } from "nitro/h3";
import { useNitroApp, useNitroHooks } from "nitro/app";
import { __handleVercelTaskQueueMessage, __retryVercelTaskQueueMessage } from "nitro/task";

export default defineHandler((event) => {
  if (!import.meta.dev && process.env.NITRO_VERCEL_TRIGGER_FUNCTION !== "1") {
    throw new HTTPError({ status: 404 });
  }
  return handleCallback(
    async (message, metadata) => {
      try {
        if (await __handleVercelTaskQueueMessage(message, metadata)) {
          return;
        }
        await useNitroHooks().callHook("vercel:queue", { message, metadata, send });
      } catch (error) {
        useNitroApp().captureError?.(error as Error, {
          event,
          tags: ["vercel:queue"],
        });
        throw error;
      }
    },
    { retry: __retryVercelTaskQueueMessage }
  )(event.req as Request);
});
