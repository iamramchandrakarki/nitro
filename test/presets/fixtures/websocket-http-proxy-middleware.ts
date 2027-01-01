import { defineHandler } from "nitro";

export default defineHandler((event) => {
  if (
    event.url.pathname.startsWith("/protected-literal/") &&
    event.req.headers.get("x-access-token") !== "allow"
  ) {
    return new Response("Unauthorized", { status: 401 });
  }
});
