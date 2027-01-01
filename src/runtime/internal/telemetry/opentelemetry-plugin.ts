import type { NitroApp } from "nitro/types";
import type { IAnyValue } from "./types.ts";
import { subscribeTracedChannels, type SpanSink } from "./subscribe.ts";

interface OpenTelemetrySpan {
  setAttributes(attributes: Record<string, unknown>): void;
  setStatus(status: { code: number; message?: string }): void;
  recordException(error: unknown): void;
  end(time?: [number, number]): void;
}

interface OpenTelemetryApi {
  SpanKind: Record<"INTERNAL" | "SERVER" | "CLIENT" | "PRODUCER" | "CONSUMER", number>;
  SpanStatusCode: { ERROR: number };
  context: { active(): unknown };
  propagation: { extract(context: unknown, carrier: Record<string, string>): unknown };
  trace: {
    getTracer(name: string): {
      startSpan(
        name: string,
        options: {
          kind: number;
          attributes: Record<string, unknown>;
          startTime?: [number, number];
        },
        context: unknown
      ): OpenTelemetrySpan;
    };
    setSpan(context: unknown, span: OpenTelemetrySpan): unknown;
  };
}

/** Bridge Nitro spans to the application's OpenTelemetry provider. */
export function installOpenTelemetryTracing(nitroApp: NitroApp, api: OpenTelemetryApi): () => void {
  const requestContexts = new WeakMap<object, unknown>();
  const unsubscribe = subscribeTracedChannels(
    ((info, start, error, span: OpenTelemetrySpan | undefined) => {
      if (!span) return;
      span.setAttributes(toAttributes(info.attributes));
      if (error !== undefined) {
        span.recordException(error);
        span.setStatus({ code: api.SpanStatusCode.ERROR, message: errorMessage(error) });
      }
      span.end();
    }) satisfies SpanSink<OpenTelemetrySpan>,
    {
      onStart(info, data, start) {
        const parent = parentContext(api, data, requestContexts);
        const span = api.trace.getTracer("nitro").startSpan(
          info.name,
          {
            kind: isServerSpan(info, data) ? api.SpanKind.SERVER : spanKind(api, info.kind),
            attributes: {},
            startTime: toHrTime(start),
          },
          parent
        );
        const context = api.trace.setSpan(parent, span);
        if (isSrvxRequest(data)) {
          requestContexts.set(data.request, context);
          if (data.request.context) requestContexts.set(data.request.context, context);
        }
        if (isH3Request(data)) {
          requestContexts.set(data.event, context);
          if (data.event.context) requestContexts.set(data.event.context, context);
        }
        return span;
      },
    }
  );
  let active = true;
  const dispose = () => {
    if (!active) return;
    active = false;
    removeCloseHook?.();
    unsubscribe();
  };
  const removeCloseHook = nitroApp.hooks?.hook("close", dispose);
  return dispose;
}

function parentContext(
  api: OpenTelemetryApi,
  data: unknown,
  requests: WeakMap<object, unknown>
): unknown {
  if (isSrvxRequest(data)) {
    const parent =
      requests.get(data.request) ||
      (data.request.context && requests.get(data.request.context)) ||
      api.context.active();
    if ("middleware" in data) return parent;
    const headers = data.request.headers;
    return api.propagation.extract(parent, headers ? Object.fromEntries(headers) : {});
  }
  if (isH3Request(data)) {
    return (
      (data.event.context && requests.get(data.event.context)) ||
      requests.get(data.event) ||
      (data.event.req && requests.get(data.event.req)) ||
      api.context.active()
    );
  }
  return api.context.active();
}

function isSrvxRequest(data: unknown): data is {
  request: { context?: object; headers?: Headers };
  middleware?: unknown;
} {
  return !!data && typeof data === "object" && "request" in data;
}

function isH3Request(data: unknown): data is {
  event: { req?: object; context?: object };
} {
  return !!data && typeof data === "object" && "event" in data;
}

function isServerSpan(info: { name: string }, data: unknown): boolean {
  return (isSrvxRequest(data) && !("middleware" in data)) || info.name === "request";
}

function toHrTime(unixNano = `${BigInt(Date.now())}000000`): [number, number] {
  const nanoseconds = BigInt(unixNano);
  return [Number(nanoseconds / 1_000_000_000n), Number(nanoseconds % 1_000_000_000n)];
}

function spanKind(api: OpenTelemetryApi, kind: number): number {
  return (
    [
      api.SpanKind.INTERNAL,
      api.SpanKind.INTERNAL,
      api.SpanKind.SERVER,
      api.SpanKind.CLIENT,
      api.SpanKind.PRODUCER,
      api.SpanKind.CONSUMER,
    ][kind] ?? api.SpanKind.INTERNAL
  );
}

function toAttributes(attributes: { key: string; value: IAnyValue }[]): Record<string, unknown> {
  return Object.fromEntries(
    attributes.flatMap(({ key, value }) => {
      const attribute = [
        value.stringValue,
        value.intValue,
        value.doubleValue,
        value.boolValue,
      ].find((item) => item != null);
      return attribute == null ? [] : [[key, attribute]];
    })
  );
}

function errorMessage(error: unknown): string {
  return typeof (error as Error)?.message === "string" ? (error as Error).message : String(error);
}
