import { describe, expect, it, vi } from "vitest";
import type { AdapterInstance, AdapterOptions, Peer } from "crossws";
import type { NitroApp } from "nitro/types";
import { initWebsocket } from "../../src/runtime/internal/websocket.ts";
import { createWebsocketAdapter } from "../../src/runtime/websocket.ts";
import { useNitroApp } from "../../src/runtime/internal/app.ts";
import type { CloudflareWebsocketAdapterOptions } from "../../src/runtime/websocket/cloudflare.ts";

vi.mock("#nitro/virtual/routing", () => ({ findRouteRules: () => [] }));
vi.mock("#nitro/virtual/app", () => ({
  createNitroApp: () => createApp(),
  initNitroPlugins: () => {},
}));

describe("application WebSocket peers", () => {
  it("leaves the application unchanged when WebSocket support is disabled", () => {
    expect(useNitroApp().websocket).toBeUndefined();
  });

  it("starts empty and exposes the bound adapter's live registry", () => {
    const app = createApp();
    const facade = initWebsocket(app);
    const adapter = createTestAdapter();

    expect(Object.isFrozen(facade)).toBe(true);
    expect(facade.peers.size).toBe(0);
    expect(initWebsocket(app)).toBe(facade);
    const boundAdapter = createWebsocketAdapter(adapter.factory, { nitroApp: app });
    expect(boundAdapter).toBe(adapter.instance);
    expect(app.websocket).toBe(facade);
    expect(adapter.factory).toHaveBeenCalledWith({ resolve: expect.any(Function) });

    const peer = { id: "peer-1", send: vi.fn() } as unknown as Peer;
    adapter.instance.peers.set("chat", new Set([peer]));
    expect(facade.peers).toBe(facade.peers);
    expect(facade.peers.get("chat")?.has(peer)).toBe(true);
    // @ts-expect-error The public registry is read-only.
    expect(() => facade.peers.set("other", new Set())).toThrow(TypeError);
    // @ts-expect-error Peer groups are read-only too.
    expect(() => facade.peers.get("chat")?.add(peer)).toThrow(TypeError);
    expect(facade.peers.has("other")).toBe(false);

    adapter.instance.peers.clear();
    expect(facade.peers.size).toBe(0);
  });

  it("rejects modern map mutations without changing the adapter registry", () => {
    const app = createApp();
    const facade = initWebsocket(app);
    const adapter = createTestAdapter();
    createWebsocketAdapter(adapter.factory, { nitroApp: app });
    const peers = facade.peers as ReadonlyMap<string, ReadonlySet<Peer>> & {
      getOrInsert(namespace: string, peers: Set<Peer>): Set<Peer>;
      getOrInsertComputed(namespace: string, callback: (namespace: string) => Set<Peer>): Set<Peer>;
    };
    const chat = adapter.instance.peers.get("chat");
    const computed = vi.fn(() => new Set<Peer>());

    expect(() => peers.getOrInsert("inserted", new Set())).toThrow(TypeError);
    expect(() => peers.getOrInsertComputed("computed", computed)).toThrow(TypeError);
    expect(computed).not.toHaveBeenCalled();
    expect(adapter.instance.peers.has("inserted")).toBe(false);
    expect(adapter.instance.peers.has("computed")).toBe(false);
    expect(adapter.instance.peers.size).toBe(1);
    expect(adapter.instance.peers.get("chat")).toBe(chat);
    expect([...facade.peers.keys()]).toEqual(["chat"]);
    expect(facade.peers.has("chat")).toBe(true);
    const forEach = vi.fn();
    facade.peers.forEach(forEach);
    expect(forEach).toHaveBeenCalledTimes(1);
    expect(forEach.mock.calls[0][0]).toBe(facade.peers.get("chat"));
    expect(forEach.mock.calls[0][1]).toBe("chat");
    expect(forEach.mock.calls[0][2]).toBe(facade.peers);
  });

  it("delegates every Crossws broadcast option to the owning adapter", () => {
    const app = createApp();
    const adapter = createTestAdapter();
    createWebsocketAdapter(adapter.factory, { nitroApp: app });
    const options = {
      namespace: "chat",
      compress: false,
      except: new Set(),
    } as Parameters<AdapterInstance["publish"]>[2];
    app.websocket!.publish("updates", { text: "hello" }, options);
    expect(adapter.publish).toHaveBeenCalledWith("updates", { text: "hello" }, options);
  });

  it("keeps peers, publishes, and resolver overrides app-scoped", () => {
    const appA = createApp();
    const appB = createApp();
    const adapterA = createTestAdapter();
    const adapterB = createTestAdapter();
    const resolve = vi.fn();
    createWebsocketAdapter(adapterA.factory, { nitroApp: appA, resolve });
    createWebsocketAdapter(adapterB.factory, { nitroApp: appB });

    expect(adapterA.factory.mock.calls[0][0]?.resolve).toBe(resolve);
    expect(adapterB.factory.mock.calls[0][0]?.resolve).not.toBe(resolve);
    appA.websocket!.publish("updates", "a");
    expect(adapterA.publish).toHaveBeenCalledWith("updates", "a", undefined);
    expect(adapterB.publish).not.toHaveBeenCalled();

    adapterB.instance.peers.clear();
    expect(appA.websocket!.peers.size).toBe(1);
    expect(appB.websocket!.peers.size).toBe(0);
  });

  it("forwards all Crossws adapter options", () => {
    const app = createApp();
    const adapter = createTestAdapter();
    const resolve = vi.fn();
    const options = {
      nitroApp: app,
      resolve,
      instanceName: "server",
      bindingName: "$DurableObject",
      resolveDurableStub: () => undefined,
    } satisfies CloudflareWebsocketAdapterOptions;
    createWebsocketAdapter(adapter.factory, options);
    expect(adapter.factory).toHaveBeenCalledWith({
      resolve,
      instanceName: "server",
      bindingName: "$DurableObject",
      resolveDurableStub: options.resolveDurableStub,
    });
  });

  it("closes an owned registry once and ignores later publishes", async () => {
    const app = createApp();
    const facade = initWebsocket(app);
    const adapter = createTestAdapter();
    const boundAdapter = createWebsocketAdapter(adapter.factory, { nitroApp: app });
    expect(facade.enabled).toBe(true);

    const closing = boundAdapter.close(1001, "shutting down");
    const repeated = boundAdapter.close(1001, "shutting down");
    expect(repeated).toBe(closing);
    facade.publish("updates", "ignored");

    await closing;
    expect(adapter.close).toHaveBeenCalledExactlyOnceWith(1001, "shutting down");
    expect(facade.enabled).toBe(false);
    expect(facade.peers.size).toBe(0);
    expect(adapter.publish).not.toHaveBeenCalled();
  });

  it("returns an empty map and ignores publish before an adapter is bound", () => {
    const app = createApp();
    const facade = initWebsocket(app);
    expect(facade.enabled).toBe(false);
    expect(facade.peers.size).toBe(0);
    expect(() => facade.publish("updates", "no adapter")).not.toThrow();
  });
});

function createApp(): NitroApp {
  return { fetch: async () => new Response("not used") };
}

function createTestAdapter() {
  const publish = vi.fn<AdapterInstance["publish"]>();
  const close = vi.fn<NonNullable<AdapterInstance["close"]>>();
  const instance = {
    peers: new Map([["chat", new Set<Peer>([{ id: "peer-1" } as Peer])]]),
    publish,
    close,
  } as AdapterInstance;
  const factory = vi.fn((_options?: AdapterOptions) => instance);
  return { factory, instance, publish, close };
}
