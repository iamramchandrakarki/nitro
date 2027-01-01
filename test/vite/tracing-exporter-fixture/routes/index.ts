import { defineHandler, getQuery } from "h3";

const channel = process.getBuiltinModule("node:diagnostics_channel").tracingChannel("app.signal");

export default defineHandler((event) => {
  const query = getQuery(event);
  return channel.traceSync(
    () => {
      if (query.error !== undefined) throw new Error("external trace error");
      return { name: "example" };
    },
    { signal: "request" }
  );
});
