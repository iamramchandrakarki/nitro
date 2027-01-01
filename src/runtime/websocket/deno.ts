import adapter from "crossws/adapters/deno";
import { createWebsocketAdapter, type WebsocketAdapterOptions } from "../websocket.ts";

export type DenoWebsocketAdapterOptions = WebsocketAdapterOptions<
  NonNullable<Parameters<typeof adapter>[0]>
>;

export default function createDenoWebsocketAdapter(
  opts?: DenoWebsocketAdapterOptions
): ReturnType<typeof adapter> {
  return createWebsocketAdapter(adapter, opts);
}
