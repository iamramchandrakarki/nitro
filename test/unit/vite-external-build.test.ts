import { describe, expect, it } from "vitest";
import type { ViteBuilder } from "vite";
import {
  registerExternalEnvironmentBuild,
  registerExternalEnvironmentBuildInContext,
  waitExternalEnvironmentBuilds,
} from "../../src/build/vite/external.ts";
import { nitro } from "../../src/vite.ts";
import type { NitroPluginContext } from "../../src/build/vite/types.ts";

type Environment = ViteBuilder["environments"][string];

describe("external Vite environment builds", () => {
  it("marks a same-builder environment built without changing Vite's boolean flag", async () => {
    const environment = createEnvironment("client");
    const ctx = createContext(environment);
    const originalPrototype = Object.getPrototypeOf(environment);

    const registration = registerExternalEnvironmentBuildInContext(
      ctx,
      environment,
      Promise.resolve()
    );

    expect(environment.isBuilt).toBe(false);
    expect(registration.environment).not.toBe(environment);
    expect(registration.environment.isBuilt).toBe(true);
    expect(typeof registration.environment.isBuilt).toBe("boolean");
    expect(Object.getPrototypeOf(registration.environment)).toBe(environment);
    expect(Object.getPrototypeOf(environment)).toBe(originalPrototype);
    expect("done" in registration.environment).toBe(false);
    expect("then" in registration.environment).toBe(false);
    expect(ctx._builder!.environments.client).toBe(registration.environment);
    await expect(registration.done).resolves.toBeUndefined();
  });

  it("rejects duplicate registration for an environment identifier", () => {
    const environment = createEnvironment("client");
    const ctx = createContext(environment);
    registerExternalEnvironmentBuildInContext(ctx, environment, Promise.resolve());

    expect(() =>
      registerExternalEnvironmentBuildInContext(ctx, environment, Promise.resolve())
    ).toThrow('External Vite environment "client" is already registered');
  });

  it("rejects an environment from a different builder with an actionable error", () => {
    const environment = createEnvironment("client");
    const ctx = createContext(environment);

    expect(() =>
      registerExternalEnvironmentBuildInContext(ctx, createEnvironment("client"), Promise.resolve())
    ).toThrow(
      'External Vite environment "client" does not belong to the builder passed to the root buildApp hook'
    );
  });

  it("reports registration attempted outside a root buildApp hook", () => {
    const ctx = { _externalBuilds: new Map() } as NitroPluginContext;
    expect(() =>
      registerExternalEnvironmentBuildInContext(ctx, createEnvironment("client"), Promise.resolve())
    ).toThrow(
      'External Vite environment "client" must be registered from a root Vite buildApp hook'
    );
  });

  it("forwards external rejection and clears the outstanding registration", async () => {
    const ctx = { _externalBuilds: new Map() } as NitroPluginContext;
    ctx._externalBuilds.set("client", Promise.reject(new Error("external client failed")));
    const wait = waitExternalEnvironmentBuilds(ctx);

    await expect(wait).rejects.toThrow("external client failed");
    expect(ctx._externalBuilds.size).toBe(0);
  });

  it("reports an unavailable plugin API before calling the scoped registration", () => {
    expect(() =>
      registerExternalEnvironmentBuild(createEnvironment("client"), Promise.resolve())
    ).toThrow("Ensure `nitro()` is included in the Vite configuration");
  });

  it("skips preparation only when explicitly disabled", async () => {
    const prepare = nitro({ prepare: false }).find((plugin) => plugin.name === "nitro:prepare")!;
    expect(await (prepare.buildApp as { handler: () => unknown }).handler()).toBeUndefined();
  });
});

function createEnvironment(name: string): Environment {
  return {
    name,
    isBuilt: false,
    config: { plugins: [] },
  } as unknown as Environment;
}

function createContext(environment: Environment): NitroPluginContext {
  return {
    _externalBuilds: new Map(),
    _builder: { environments: { [environment.name]: environment } } as ViteBuilder,
  } as NitroPluginContext;
}
