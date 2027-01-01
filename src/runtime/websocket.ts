import type { Adapter, AdapterInstance, AdapterOptions } from "crossws";
import type { NitroApp } from "nitro/types";
import { resolveWebsocketHooks, useNitroApp } from "./internal/app.ts";
import {
  createWebsocketAdapter as createAdapter,
  type WebsocketAdapterOptions,
} from "./internal/websocket.ts";

export type { WebsocketAdapterOptions } from "./internal/websocket.ts";
export { resolveWebsocketHooks } from "./internal/app.ts";

/** @experimental Create a Crossws adapter owned by a Nitro application. */
export function createWebsocketAdapter<T extends AdapterInstance, O extends AdapterOptions>(
  adapterFactory: Adapter<T, O>,
  opts?: WebsocketAdapterOptions<O>
): T {
  return createAdapter(adapterFactory, {
    ...opts,
    nitroApp: opts?.nitroApp ?? useNitroApp(),
    resolve: opts?.resolve ?? resolveWebsocketHooks,
  } as WebsocketAdapterOptions<O> & { nitroApp: NitroApp });
}
