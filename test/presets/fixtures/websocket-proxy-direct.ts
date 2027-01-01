import { defineWebSocketHandler } from "nitro";

export default defineWebSocketHandler({
  open(peer) {
    peer.send(
      JSON.stringify({
        url: peer.request?.url,
        upgrade: peer.request?.headers.get("upgrade"),
        forwarded: peer.request?.headers.get("x-proxy-extra"),
      })
    );
  },
  message(peer, message) {
    peer.send(`direct:${message.text()}`);
  },
});
