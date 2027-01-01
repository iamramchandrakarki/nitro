import { describe, expect, it } from "vitest";
import { tracingChannel } from "node:diagnostics_channel";
import type { SpanInfo } from "nitro/tracing";
import type { NitroApp } from "nitro/types";
import { shouldUseBuiltinTracingSink } from "../../src/config/resolvers/tracing.ts";
import { installOpenTelemetryTracing } from "../../src/runtime/internal/telemetry/opentelemetry-plugin.ts";
import {
  subscribeTracedChannel,
  subscribeTracedChannels,
} from "../../src/runtime/internal/telemetry/subscribe.ts";

const info: SpanInfo = { name: "operation", kind: 1, attributes: [] };

describe("external tracing subscriptions", () => {
  it("delivers synchronous success and error signals, with onStart state", () => {
    const channel = tracingChannel("test.external.signal.sync");
    const observed: unknown[] = [];
    const unsubscribe = subscribeTracedChannel(
      "test.external.signal.sync",
      (span, start, error, state) => observed.push({ span, start, error, state }),
      { describe: () => info, onStart: () => "provider state" }
    );
    expect(channel.traceSync(() => "ok", {})).toBe("ok");
    const expected = new TypeError("failed");
    expect(() =>
      channel.traceSync(() => {
        throw expected;
      }, {})
    ).toThrow("failed");
    expect(observed).toHaveLength(2);
    expect(observed).toEqual([
      { span: info, start: expect.any(String), error: undefined, state: "provider state" },
      { span: info, start: expect.any(String), error: expected, state: "provider state" },
    ]);
    unsubscribe();
    unsubscribe();
  });

  it("delivers an asynchronous operation exactly once at asyncEnd", async () => {
    let phase = "";
    const observed: string[] = [];
    const unsubscribe = subscribeTracedChannel(
      "test.external.signal.async",
      () => observed.push(phase),
      { describe: () => info }
    );
    const channel = tracingChannel("test.external.signal.async");
    const result = channel.tracePromise(async () => "ok", {});
    phase = "before await";
    expect(await result).toBe("ok");
    phase = "after await";
    unsubscribe();
    expect(observed).toEqual(["before await"]);
  });

  it("unregisters one subscription without affecting another", () => {
    const channel = tracingChannel("test.external.signal.unsubscribe");
    const first: unknown[] = [];
    const second: unknown[] = [];
    const unsubscribeFirst = subscribeTracedChannel(
      "test.external.signal.unsubscribe",
      (span) => first.push(span),
      {
        describe: () => info,
      }
    );
    const unsubscribeSecond = subscribeTracedChannel(
      "test.external.signal.unsubscribe",
      (span) => second.push(span),
      {
        describe: () => info,
      }
    );
    channel.traceSync(() => "first", {});
    unsubscribeFirst();
    channel.traceSync(() => "second", {});
    unsubscribeSecond();
    channel.traceSync(() => "ignored", {});
    expect(first).toEqual([info]);
    expect(second).toEqual([info, info]);
  });

  it("is inert without a diagnostics channel and tolerates exporter errors", () => {
    const original = process.getBuiltinModule;
    try {
      process.getBuiltinModule = () => undefined;
      expect(subscribeTracedChannels(() => {})()).toBeUndefined();
      expect(
        subscribeTracedChannel("test.external.missing", () => {}, { describe: () => info })()
      ).toBeUndefined();
    } finally {
      process.getBuiltinModule = original;
    }

    const channel = tracingChannel("test.external.signal.error");
    const unsubscribe = subscribeTracedChannel(
      "test.external.signal.error",
      () => {
        throw new Error("sink failed");
      },
      {
        describe: () => info,
        onStart: () => {
          throw new Error("provider failed");
        },
      }
    );
    expect(channel.traceSync(() => "ok", {})).toBe("ok");
    unsubscribe();
  });
});

describe("external tracing configuration", () => {
  it("replaces automatic platform sinks while producers remain enabled", () => {
    expect(shouldUseBuiltinTracingSink({ tracingChannel: true })).toBe(true);
    expect(
      shouldUseBuiltinTracingSink({
        tracingChannel: true,
        tracing: { exporter: "./telemetry/plugin.ts" },
      })
    ).toBe(false);
    expect(
      shouldUseBuiltinTracingSink({
        tracingChannel: true,
        tracing: { exporter: "@opentelemetry/api" },
      })
    ).toBe(false);
    expect(shouldUseBuiltinTracingSink({ tracing: { exporter: "@opentelemetry/api" } })).toBe(
      false
    );
  });
});

describe("external OpenTelemetry bridge", () => {
  it("ends application-provider spans and forwards errors", () => {
    const spans: Array<{
      ended: number;
      exceptions: unknown[];
      status?: unknown;
      end(): void;
      setAttributes(): void;
      setStatus(status: unknown): void;
      recordException(error: unknown): void;
    }> = [];
    const api = {
      SpanKind: { INTERNAL: 0, SERVER: 1, CLIENT: 2, PRODUCER: 3, CONSUMER: 4 },
      SpanStatusCode: { ERROR: 2 },
      context: { active: () => ({ parent: true }) },
      propagation: { extract: (context: unknown) => context },
      trace: {
        getTracer: () => ({
          startSpan: () => {
            const span = {
              ended: 0,
              exceptions: [] as unknown[],
              status: undefined as unknown,
              setAttributes() {},
              setStatus(status: unknown) {
                this.status = status;
              },
              recordException(error: unknown) {
                this.exceptions.push(error);
              },
              end() {
                this.ended++;
              },
            };
            spans.push(span);
            return span;
          },
        }),
        setSpan: (_context: unknown, span: unknown) => span,
      },
    };
    const close = installOpenTelemetryTracing(
      {
        hooks: { hook: () => {} },
      } as unknown as NitroApp,
      api
    );
    const channel = tracingChannel("h3.request");
    const data = {
      type: "route",
      event: {
        req: { method: "GET" },
        url: { pathname: "/" },
        context: {},
      },
    };
    expect(channel.traceSync(() => "ok", data)).toBe("ok");
    expect(() =>
      channel.traceSync(() => {
        throw new Error("forwarded error");
      }, data)
    ).toThrow("forwarded error");
    expect(spans).toHaveLength(2);
    expect(spans.every((span) => span.ended === 1)).toBe(true);
    expect(spans[1].exceptions[0]).toBeInstanceOf(Error);
    expect(spans[1].status).toEqual({ code: 2, message: "forwarded error" });
    close();
  });
});
