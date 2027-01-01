import { defineEventHandler } from "nitro/h3";
import { serverFetch } from "nitro/app";

export default defineEventHandler(async (event) => {
  const options = { headers: { range: "bytes=0-7" } };
  const internal = await serverFetch("/access-assets/private/protected.txt", options, event.req);
  return {
    status: internal.status,
    contentType: internal.headers.get("content-type"),
    contentRange: internal.headers.get("content-range"),
    body: await internal.text(),
  };
});
