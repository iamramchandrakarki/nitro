import type { Adapter, AdapterInstance, AdapterOptions, Peer } from "crossws";
import type { NitroApp, NitroWebsocket } from "nitro/types";

export type WebsocketAdapterOptions<O extends AdapterOptions = AdapterOptions> = O & {
  /** The application that owns this adapter's peer registry. */
  nitroApp?: NitroApp;
};

const states = new WeakMap<Readonly<NitroWebsocket>, WebsocketState>();

/** @internal Initialize the opt-in WebSocket facade for a Nitro app. */
export function initWebsocket(nitroApp: NitroApp): Readonly<NitroWebsocket> {
  if (nitroApp.websocket) return nitroApp.websocket;
  const state: WebsocketState = { closed: false };
  const facade: NitroWebsocket = {
    get enabled() {
      return !!state.adapter && !state.closed;
    },
    get peers() {
      return state.closed || !state.adapter ? emptyPeers : state.peers!;
    },
    publish(topic, message, options) {
      if (!state.closed) state.adapter?.publish(topic, message, options);
    },
  };
  states.set(facade, state);
  nitroApp.websocket = Object.freeze(facade);
  return nitroApp.websocket;
}

/** @experimental Bind a Crossws adapter to an application's live peer facade. */
export function createWebsocketAdapter<T extends AdapterInstance, O extends AdapterOptions>(
  factory: Adapter<T, O>,
  options: WebsocketAdapterOptions<O> & { nitroApp: NitroApp }
): T {
  const { nitroApp, ...adapterOptions } = options;
  const facade = initWebsocket(nitroApp);
  const adapter = factory({ ...adapterOptions } as unknown as O);
  const state = states.get(facade)!;
  state.adapter = adapter;
  state.peers = readonlyPeers(adapter.peers);
  state.closed = false;
  const close = adapter.close.bind(adapter);
  let closing: Promise<void> | undefined;
  Object.defineProperty(adapter, "close", {
    configurable: true,
    writable: true,
    value: (code?: number, reason?: string): Promise<void> => {
      state.closed = true;
      closing ||= Promise.resolve()
        .then(() => close(code, reason))
        .finally(() => adapter.peers.clear());
      return closing;
    },
  });
  return adapter;
}

interface WebsocketState {
  adapter?: AdapterInstance;
  peers?: ReadonlyMap<string, ReadonlySet<Peer>>;
  closed: boolean;
}

const emptyPeers: ReadonlyMap<string, ReadonlySet<Peer>> = readonlyPeers(new Map());
const peerSets = new WeakMap<Set<Peer>, ReadonlySet<Peer>>();

function readonlyPeers(peers: Map<string, Set<Peer>>): ReadonlyMap<string, ReadonlySet<Peer>> {
  const view = new Proxy(peers, {
    get(target, property, receiver) {
      if (
        property === "set" ||
        property === "delete" ||
        property === "clear" ||
        property === "getOrInsert" ||
        property === "getOrInsertComputed"
      ) {
        return rejectMutation;
      }
      if (property === "get") {
        return (namespace: string) => {
          const peers = target.get(namespace);
          return peers && readonlyPeerSet(peers);
        };
      }
      if (property === "values") {
        return function* () {
          for (const peers of target.values()) yield readonlyPeerSet(peers);
        };
      }
      if (property === "entries" || property === Symbol.iterator) {
        return function* () {
          for (const [namespace, peers] of target)
            yield [namespace, readonlyPeerSet(peers)] as const;
        };
      }
      if (property === "forEach") {
        return (
          callback: (
            peers: ReadonlySet<Peer>,
            namespace: string,
            registry: ReadonlyMap<string, ReadonlySet<Peer>>
          ) => void,
          thisArg?: unknown
        ) => {
          target.forEach((peers, namespace) =>
            callback.call(thisArg, readonlyPeerSet(peers), namespace, receiver)
          );
        };
      }
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  return view;
}

function readonlyPeerSet(peers: Set<Peer>): ReadonlySet<Peer> {
  let view = peerSets.get(peers);
  if (!view) {
    view = new Proxy(peers, {
      get(target, property) {
        if (property === "add" || property === "delete" || property === "clear") {
          return rejectMutation;
        }
        const value = Reflect.get(target, property, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    peerSets.set(peers, view);
  }
  return view;
}

function rejectMutation(): never {
  throw new TypeError("The application WebSocket peer registry is read-only.");
}
