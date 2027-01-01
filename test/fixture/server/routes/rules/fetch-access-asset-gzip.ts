import { defineEventHandler } from "nitro/h3";
import { serverFetch } from "nitro/app";

export default defineEventHandler((event) =>
  serverFetch(
    "/access-assets/private/large.txt",
    {
      headers: { "accept-encoding": "gzip" },
    },
    event.req
  )
);
