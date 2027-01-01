import { defineWebSocketHandler } from "nitro";

export default defineWebSocketHandler({
  open(peer) {
    peer.send(
      JSON.stringify({
        direct: true,
        url: peer.request?.url,
        authorization: peer.request?.headers.get("authorization"),
        forwarded: peer.request?.headers.get("x-proxy-extra"),
      })
    );
  },
  message(peer, message) {
    peer.send(`direct:${message.text()}`);
  },
});
