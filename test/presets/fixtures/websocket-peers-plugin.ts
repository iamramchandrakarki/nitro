import { definePlugin } from "nitro";
import type { NitroWebsocket } from "nitro/types";

export const startupWebsocket: { value?: Readonly<NitroWebsocket>; count?: number } = {};

export default definePlugin((app) => {
  startupWebsocket.value = app.websocket;
  startupWebsocket.count = app.websocket?.peers.size;
});
