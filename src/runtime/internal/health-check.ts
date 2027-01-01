import type { NitroApp, NitroHealthCheck } from "nitro/types";

const MAX_CHECKS = 32;
const CHECK_NAME = /^[A-Za-z][\w:.-]{0,63}$/;

type Probe = "startup" | "liveness" | "readiness";
type CheckStatus = "UP" | "DOWN" | "PENDING";
type CheckResult = { status: CheckStatus; errorCode?: string };
type RegisteredCheck = { check: NitroHealthCheck; startup: boolean };

export function initHealthCheck(app: NitroApp, path: string): void {
  const basePath = path === "/" ? "" : path.replace(/\/+$/, "");
  const routes = new Map<string, Probe>([
    [`${basePath}/startup`, "startup"],
    [`${basePath}/liveness`, "liveness"],
    [`${basePath}/readiness`, "readiness"],
  ]);
  const checks = new Map<string, RegisteredCheck>();
  let shutdown = false;
  let observedReady: Promise<void> | undefined;
  let initPending = false;
  let initFailed = false;

  const register = (name: string, check: NitroHealthCheck, startup: boolean) => {
    if (!CHECK_NAME.test(name) || name.startsWith("nitro:")) {
      throw new Error(
        "Health check names must start with a letter and use up to 64 letters, numbers, `_`, `-`, `.`, or `:`."
      );
    }
    if (typeof check !== "function") {
      throw new TypeError(`Health check \`${name}\` must be a function.`);
    }
    const existing = checks.get(name);
    if (existing) {
      if (existing.check === check && existing.startup === startup) {
        return;
      }
      throw new Error(`Health check \`${name}\` is already registered.`);
    }
    if (checks.size >= MAX_CHECKS) {
      throw new Error(`At most ${MAX_CHECKS} health checks can be registered.`);
    }
    checks.set(name, { check, startup });
  };

  app.registerStartupCheck = (name, check) => register(name, check, true);
  app.registerReadinessCheck = (name, check) => register(name, check, false);
  const markUnready = () => {
    shutdown = true;
  };
  app.hooks?.hook("shutdown", markUnready);
  app.hooks?.hook("close", markUnready);

  const appFetch = app.fetch;
  const syncInitialization = () => {
    if (observedReady === app.ready) {
      return;
    }
    observedReady = app.ready;
    initPending = !!app.ready;
    if (app.ready) {
      initFailed = false;
      app.ready.then(
        () => {
          initPending = false;
        },
        () => {
          initPending = false;
          initFailed = true;
        }
      );
    }
  };
  syncInitialization();

  app.fetch = (req) => {
    const probe = req.method === "GET" ? routes.get(new URL(req.url).pathname) : undefined;
    if (!probe) {
      return appFetch(req);
    }
    if (probe === "liveness") {
      return healthResponse(200, { status: "UP" });
    }
    if (probe === "readiness" && shutdown) {
      return shutdownResponse();
    }

    syncInitialization();
    return runProbe(probe);
  };

  async function runProbe(probe: Exclude<Probe, "liveness">): Promise<Response> {
    await Promise.resolve();
    syncInitialization();
    if (initPending || initFailed) {
      return healthResponse(503, {
        status: initFailed ? "DOWN" : "INITIALIZING",
        checks: {
          "nitro:init": initFailed
            ? { status: "DOWN", errorCode: "INITIALIZATION_FAILED" }
            : { status: "PENDING" },
          ...(initFailed
            ? {}
            : Object.fromEntries(
                registeredChecks(checks, probe).map(([name]) => [name, { status: "PENDING" }])
              )),
        },
      });
    }
    const results = await Promise.all(
      registeredChecks(checks, probe).map(async ([name, { check }]) => {
        try {
          await check();
          return [name, { status: "UP" }] as const;
        } catch {
          return [name, { status: "DOWN", errorCode: "CHECK_FAILED" }] as const;
        }
      })
    );
    await Promise.resolve();
    if (probe === "readiness" && shutdown) {
      return shutdownResponse();
    }
    const checksByName: Record<string, CheckResult> = {
      "nitro:init": { status: "UP" },
      ...Object.fromEntries(results),
    };
    const up = results.every(([, result]) => result.status === "UP");
    return healthResponse(up ? 200 : 503, { status: up ? "UP" : "DOWN", checks: checksByName });
  }
}

function registeredChecks(checks: Map<string, RegisteredCheck>, probe: Exclude<Probe, "liveness">) {
  return [...checks].filter(([, check]) => probe === "readiness" || check.startup);
}

function shutdownResponse(): Response {
  return healthResponse(503, {
    status: "DOWN",
    checks: { "nitro:shutdown": { status: "DOWN", errorCode: "SHUTTING_DOWN" } },
  });
}

function healthResponse(
  status: number,
  body: { status: "UP" | "DOWN" | "INITIALIZING"; checks?: Record<string, CheckResult> }
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "cache-control": "no-store", "content-type": "application/json" },
  });
}
