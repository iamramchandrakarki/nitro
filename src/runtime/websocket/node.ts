import adapter from "crossws/adapters/node";
import { createWebsocketAdapter, type WebsocketAdapterOptions } from "../websocket.ts";

export type NodeWebsocketAdapterOptions = WebsocketAdapterOptions<
  NonNullable<Parameters<typeof adapter>[0]>
>;

export default function createNodeWebsocketAdapter(
  opts?: NodeWebsocketAdapterOptions
): ReturnType<typeof adapter> {
  return createWebsocketAdapter(adapter, opts);
}
