import adapter from "crossws/adapters/cloudflare";
import type { Peer } from "crossws";
import type { ServerRequest } from "srvx";
import { createWebsocketAdapter, type WebsocketAdapterOptions } from "../websocket.ts";
import { resolveWebsocketHooks, useNitroApp } from "../internal/app.ts";

export type CloudflareWebsocketAdapterOptions = WebsocketAdapterOptions<
  NonNullable<Parameters<typeof adapter>[0]>
>;

export default function createCloudflareWebsocketAdapter(
  opts: CloudflareWebsocketAdapterOptions = {}
): ReturnType<typeof adapter> {
  const nitroApp = opts.nitroApp || useNitroApp();
  let restoring: Peer[] | undefined;
  const crossws = createWebsocketAdapter(adapter, {
    ...opts,
    nitroApp,
    hooks: {
      ...opts.hooks,
      message(peer, message) {
        if (restoring) {
          restoring.push(peer);
          return;
        }
        return opts.hooks?.message?.(peer, message);
      },
    },
    resolve: async (request) => {
      if (restoring && !request.headers.has("upgrade")) {
        request.headers.set("upgrade", "websocket");
      }
      const hooks = await (opts.resolve
        ? opts.resolve(request)
        : resolveWebsocketHooks(request as ServerRequest));
      if (!restoring) {
        return hooks;
      }
      return {
        ...hooks,
        message(peer, message) {
          if (!restoring) {
            return hooks.message?.(peer, message);
          }
        },
      };
    },
  });
  const handleDurableInit = crossws.handleDurableInit.bind(crossws);
  crossws.handleDurableInit = (obj, state, env) => {
    handleDurableInit(obj, state, env);
    const sockets = state.getWebSockets();
    if (sockets.length === 0) {
      return;
    }
    void state.blockConcurrencyWhile(async () => {
      try {
        for (const socket of sockets) {
          restoring = [];
          await crossws.handleDurableMessage(obj, socket, "");
          if (restoring[0]) {
            restorePeer(crossws.peers, restoring[0]);
          }
        }
      } finally {
        restoring = undefined;
      }
    });
  };
  return crossws;
}

function restorePeer(registry: Map<string, Set<Peer>>, peer: Peer): void {
  let peers = registry.get(peer.namespace);
  if (!peers) {
    peers = new Set();
    registry.set(peer.namespace, peers);
  }
  for (const existing of peers) {
    if (existing.id === peer.id) {
      peers.delete(existing);
    }
  }
  peers.add(peer);
}
