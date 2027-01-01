import { defineWebSocketHandler } from "nitro";

let upgradeRequest: { url: string; headers: Record<string, string> } | undefined;

export default defineWebSocketHandler({
  upgrade(request) {
    upgradeRequest = { url: request.url, headers: Object.fromEntries(request.headers) };
  },
  open(peer) {
    peer.send(
      JSON.stringify({
        url: peer.request?.url,
        upgrade: peer.request?.headers.get("upgrade"),
        acceptEncoding: peer.request?.headers.get("accept-encoding"),
        clientSecret: peer.request?.headers.get("x-client-secret"),
        authorization: peer.request?.headers.get("authorization"),
        cookie: peer.request?.headers.get("cookie"),
        extra: peer.request?.headers.get("x-proxy-test"),
        forwarded: peer.request?.headers.get("x-proxy-extra"),
        upgradeRequest,
      })
    );
  },
  message(peer, message) {
    peer.send(`direct:${message.text()}`);
  },
});
