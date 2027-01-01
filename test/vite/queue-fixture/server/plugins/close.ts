import { appendFile } from "node:fs/promises";
import { definePlugin } from "nitro";
export default definePlugin((app) => {
  app.hooks.hook("close", async () => {
    await appendFile(process.env.NITRO_TEST_QUEUE_LOG!, "closed\n");
  });
});
