import { defineEventHandler } from "nitro/h3";
import { serverFetch } from "nitro/app";

export default defineEventHandler((event) =>
  serverFetch("/rules/access-inherit/reset", {}, event.req)
);
