import { definePlugin } from "nitro";
import { subscribeTracedChannel, subscribeTracedChannels } from "nitro/tracing";

export const probe: Array<{
  channel: string;
  name: string;
  error?: string;
  state?: string;
}> = [];

export default definePlugin((app) => {
  const unsubscribeChannel = subscribeTracedChannel(
    "app.signal",
    (info, _start, error, state) => {
      probe.push({
        channel: "app.signal",
        name: info.name,
        error: error instanceof Error ? error.message : undefined,
        state,
      });
    },
    {
      describe: () => ({ name: "signal", kind: 1, attributes: [] }),
      onStart: () => "application context",
    }
  );
  const unsubscribeBuiltins = subscribeTracedChannels((info, _start, error) => {
    probe.push({
      channel: "builtin",
      name: info.name,
      error: error instanceof Error ? error.message : undefined,
    });
  });
  let closed = false;
  app.hooks?.hook("close", () => {
    if (closed) return;
    closed = true;
    unsubscribeChannel();
    unsubscribeBuiltins();
  });
});
