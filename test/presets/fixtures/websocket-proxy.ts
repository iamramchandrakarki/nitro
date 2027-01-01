import { defineHandler } from "nitro";

export default defineHandler(() => new Response("Not Found", { status: 404 }));
