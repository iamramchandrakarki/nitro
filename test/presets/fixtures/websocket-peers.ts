import { defineHandler, defineWebSocketHandler } from "nitro";
import { useNitroApp } from "nitro/app";
import { startupWebsocket } from "./websocket-peers-plugin.ts";

export default defineWebSocketHandler(
  {
    open(peer) {
      peer.send("ready");
      peer.subscribe("updates");
    },
    message(peer, message) {
      peer.send(`echo:${message.text()}`);
    },
  },
  defineHandler((request) => {
    const websocket = useNitroApp().websocket;
    const ids = [...(websocket?.peers.values() || [])].flatMap((peers) =>
      [...peers].map((peer) => peer.id)
    );
    if (new URL(request.url).searchParams.has("publish")) {
      websocket!.publish("updates", "broadcast-from-http");
    }
    return Response.json({
      enabled: websocket?.enabled ?? false,
      peers: ids.sort(),
      startupEnabled: startupWebsocket.value?.enabled ?? false,
      startupCount: startupWebsocket.count,
      facadePersistent: websocket === startupWebsocket.value,
    });
  })
);
