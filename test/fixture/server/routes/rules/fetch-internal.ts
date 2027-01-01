import { defineEventHandler } from "nitro/h3";
import { serverFetch } from "nitro/app";

export default defineEventHandler(async (event) => {
  const response = await serverFetch("/rules/access-internal", {}, event.req);
  const text = await response.text();
  if (response.status !== 200) {
    throw new Error(`Subrequest received ${response.status}: ${text}`);
  }
  return "ok";
});
