import adapter from "crossws/adapters/bun";
import { createWebsocketAdapter, type WebsocketAdapterOptions } from "../websocket.ts";

export type BunWebsocketAdapterOptions = WebsocketAdapterOptions<
  NonNullable<Parameters<typeof adapter>[0]>
>;

export default function createBunWebsocketAdapter(
  opts?: BunWebsocketAdapterOptions
): ReturnType<typeof adapter> {
  return createWebsocketAdapter(adapter, opts);
}
