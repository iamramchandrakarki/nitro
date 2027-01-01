import type { AdapterInstance, Peer } from "crossws";

/** @experimental Application-scoped access to the active Crossws adapter. */
export interface NitroWebsocket {
  /** Whether an adapter is bound to the application and still open. */
  readonly enabled: boolean;
  /** Live Crossws namespaces and their currently connected peers. */
  readonly peers: ReadonlyMap<string, ReadonlySet<Peer>>;
  /** Broadcast to Crossws peers subscribed to the topic. */
  readonly publish: AdapterInstance["publish"];
}
