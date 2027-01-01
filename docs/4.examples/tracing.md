---
category: features
icon: i-lucide-activity
---

# Tracing

> Instrument the request lifecycle with diagnostics channels and the built-in tracing logger.

<!-- automd:ui-code-tree src="../../examples/tracing" default="nitro.config.ts" ignore="README.md,GUIDE.md" expandAll -->

::code-tree{defaultValue="nitro.config.ts" expandAll}

```ts [nitro.config.ts]
import { defineConfig } from "nitro";

export default defineConfig({
  serverDir: true,

  // Instrument the h3, srvx, unstorage and db0 tracing channels.
  tracingChannel: true,

  experimental: {
    // Log every completed span to the console (built-in, dependency-free sink).
    tracingLogger: true,
  },
});
```

```json [package.json]
{
  "type": "module",
  "scripts": {
    "build": "nitro build",
    "dev": "nitro dev",
    "preview": "node .output/server/index.mjs"
  },
  "dependencies": {
    "unstorage": "^2.0.0-beta.0"
  },
  "devDependencies": {
    "nitro": "latest",
    "rolldown": "latest"
  }
}
```

```json [tsconfig.json]
{
  "extends": "nitro/tsconfig"
}
```

```ts [server/middleware/timing.ts]
import { defineMiddleware } from "nitro";

// A trivial middleware — each request produces its own `middleware` span.
export default defineMiddleware((event) => {
  event.context.requestedAt = Date.now();
});
```

```ts [server/routes/index.ts]
import { defineHandler } from "nitro";
import { useKV } from "nitro/kv";

// Reads and writes storage so the request emits `unstorage.*` spans (CLIENT)
// alongside the `srvx.request`, `middleware` and route (`h3.request`) spans.
export default defineHandler(async () => {
  const storage = useKV();
  const hits = ((await storage.getItem<number>("hits")) ?? 0) + 1;
  await storage.setItem("hits", hits);
  return { message: "Hello from the Nitro tracing demo", hits };
});
```

```ts [server/routes/users/[id].ts]
import { defineHandler } from "nitro";

// A dynamic route — spans are named by the matched route template
// (`GET /users/:id`), not the concrete path, to keep cardinality low.
export default defineHandler((event) => ({
  user: { id: event.context.params!.id },
}));
```

::

<!-- /automd -->

<!-- automd:file src="../../examples/tracing/README.md" -->

Nitro can instrument its request lifecycle through Node [diagnostics channels](https://nodejs.org/api/diagnostics_channel.html) — no OpenTelemetry SDK required. This example turns instrumentation on and enables the built-in console logger, which groups every h3, srvx, unstorage and db0 span into a per-request timeline (waterfall).

## Enabling tracing

```ts [nitro.config.ts]
import { defineConfig } from "nitro";

export default defineConfig({
  // Instrument the h3, srvx, unstorage and db0 tracing channels.
  tracingChannel: true,

  experimental: {
    // Log every completed span to the console (built-in, dependency-free sink).
    tracingLogger: true,
  },
});
```

`tracingChannel: true` wires up the producers (it accepts `{ h3, srvx, unstorage, db0 }` to trace a subset). `experimental.tracingLogger` adds a built-in sink that `console.log`s each completed span — a dependency-free alternative to a vendor exporter, handy for local development.

## Try it

```sh
npm run dev
# then, in another terminal:
curl http://localhost:3000/
curl http://localhost:3000/users/42
```

Each request prints a timeline of its spans to the console — the middleware, the matched route, and every storage operation, positioned and sized by when they ran and how long they took:

```
▶ GET /  4.10ms  (4 spans)
  middleware GET /             █·······················   0.12ms h3.handler_type=middleware http.route=/
  GET /                        ·███████████████████·····   2.49ms h3.handler_type=route http.route=/
  getItem                      ···██····················   0.18ms db.operation=getItem db.system=memory unstorage.keys_count=1
  setItem                      ·····██··················   0.16ms db.operation=setItem db.system=memory unstorage.keys_count=1
```

The header line (`▶`) is the request itself — its method, path and total time; the rows below are the spans that ran within it. Note the dynamic route is named by its matched template — `GET /users/:id`, not `/users/42` — keeping span names low-cardinality per the OpenTelemetry HTTP conventions.

The request boundary comes from Nitro's `request`/`response` runtime hooks, so grouping works identically in `vite dev` and in a production build. Spans are grouped per request via async context, so timelines for concurrent requests stay separate, and a failed span is marked `✖` with its error message.

## What gets traced

| Channel | Span | Emitted by |
| --- | --- | --- |
| `h3.request` | each matched route and middleware | `server/routes/*`, `server/middleware/*` |
| `unstorage.*` | each storage operation (`getItem`, `setItem`, …) | `useKV()` in `server/routes/index.ts` |
| `srvx.request` | the whole request, with response status | the srvx server layer |

<!-- /automd -->

## External tracing

**🧪 Experimental!** The `tracing.exporter` and `nitro/tracing` APIs marked `@experimental` may change.

Use a Nitro plugin as a custom sink. Setting `exporter` enables the h3, srvx, unstorage and db0 producers, like `tracingChannel: true`, without enabling the automatic Cloudflare or Vercel tracing sink. You can restrict producers by combining it with `tracingChannel: { srvx: false, h3: true, unstorage: true, db0: true }`.

```ts [nitro.config.ts]
import { defineConfig } from "nitro";

export default defineConfig({
  tracing: {
    exporter: "./telemetry/plugin.ts",
  },
});
```

The exporter module is resolved from the application project. Subscribe to all built-in channels, or describe an application-owned channel. Always dispose subscriptions when the app closes; the disposer is idempotent.

```ts [telemetry/plugin.ts]
import { definePlugin } from "nitro";
import { subscribeTracedChannel } from "nitro/tracing";

export default definePlugin((app) => {
  const unsubscribe = subscribeTracedChannel(
    "app.operation",
    (info, startTimeUnixNano, error) => {
      // Forward the completed signal to your telemetry provider.
      console.log(info.name, startTimeUnixNano, error);
    },
    {
      describe: () => ({
        name: "application operation",
        kind: 1,
        attributes: [],
      }),
    },
  );

  app.hooks.hook("close", unsubscribe);
});
```

Application channels can use Node's [`tracingChannel`](https://nodejs.org/api/diagnostics_channel.html#class-tracingchannel). Keep channel and span names low-cardinality, and do not put credentials or other sensitive values in payload attributes. Applications that only need built-in signals can call `subscribeTracedChannels` without a `describe` option.

### OpenTelemetry

Install `@opentelemetry/api` as an application dependency and select it as the exporter on a Node preset:

```ts [nitro.config.ts]
import { defineConfig } from "nitro";

export default defineConfig({
  tracing: {
    exporter: "@opentelemetry/api",
  },
});
```

Nitro resolves the optional API from the application project and forwards normalized spans, attributes, errors and timings to its registered tracer provider. Your application remains responsible for installing and registering an [OpenTelemetry SDK, tracer provider, and exporter](https://opentelemetry.io/docs/languages/js/instrumentation/#initialize-tracing). Nitro does not choose an SDK, configure an exporter, or emit telemetry when external tracing is not configured.
