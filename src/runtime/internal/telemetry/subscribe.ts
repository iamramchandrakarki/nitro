import type { ChannelDescriber, SpanInfo } from "./types.ts";
import { TRACED_CHANNELS } from "./channels.ts";
import { Span } from "./span.ts";

/**
 * Called once per completed traced operation with the span info (derived from
 * the completed payload, falling back to the start-time payload for `onStart`
 * subscriptions), the operation start time (unix nanoseconds, as an OTLP
 * `*UnixNano` string), the operation's error (`undefined` when it succeeded)
 * and the state returned by `onStart` (`undefined` without one). A sink turns
 * this into whatever its platform consumes — an OTLP export, a log line, a
 * platform span, …
 */
export type SpanSink<S = unknown> = (
  info: SpanInfo,
  startTimeUnixNano: string,
  error: unknown,
  state: S | undefined
) => void;

export interface SubscribeTracedChannelsOptions<S = unknown> {
  /**
   * Called synchronously when a traced operation starts, inside its execution
   * context — where platform span APIs like Cloudflare's `enterSpan` must be
   * called. Returned state is handed back to `onSpan` at completion.
   */
  onStart?: (info: SpanInfo, data: unknown, startTimeUnixNano: string) => S | undefined;
  /** Describe a custom channel's payload. Built-in channels have a default describer. */
  describe?: ChannelDescriber;
}

/**
 * Subscribes to the tracing channels declared in `TRACED_CHANNELS` (produced by
 * h3, srvx, unstorage, …) and invokes `onSpan` once per completed operation.
 * Returns an idempotent disposer; without a diagnostics channel this is a no-op.
 */
export function subscribeTracedChannels<S = unknown>(
  onSpan: SpanSink<S>,
  options?: SubscribeTracedChannelsOptions<S>
): () => void {
  const disposers = Object.keys(TRACED_CHANNELS).map((name) =>
    subscribeTracedChannel(name, onSpan, options)
  );
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    for (const dispose of disposers) dispose();
  };
}

/** Subscribe to one built-in or explicitly described application tracing channel. */
export function subscribeTracedChannel<S = unknown>(
  name: string,
  onSpan: SpanSink<S>,
  options?: SubscribeTracedChannelsOptions<S>
): () => void {
  const diagnostics = globalThis.process?.getBuiltinModule?.("node:diagnostics_channel");
  const describe = options?.describe || TRACED_CHANNELS[name];
  if (!diagnostics?.subscribe || !describe) return () => {};

  let channel = channels.get(name);
  if (!channel) {
    if (channels.size >= MAX_TRACED_CHANNELS) return () => {};
    channel = subscribeChannel(name);
    channels.set(name, channel);
  }
  const pending = new WeakMap<object, { start: string; info?: SpanInfo; state?: S }>();
  const started = (message: unknown) => {
    if (!isObject(message) || pending.has(message)) return;
    const entry: { start: string; info?: SpanInfo; state?: S } = {
      start: Span.nowUnixNano(),
    };
    try {
      entry.info = describe(name, message);
    } catch {}
    if (options?.onStart && entry.info !== undefined) {
      try {
        entry.state = options.onStart(entry.info, message, entry.start);
      } catch {}
    }
    pending.set(message, entry);
  };
  const complete = (message: unknown) => {
    if (!isObject(message)) return;
    const entry = pending.get(message);
    if (entry === undefined) return;
    pending.delete(message);
    let info: SpanInfo | undefined;
    try {
      info = describe(name, message);
    } catch {}
    info ??= options?.onStart ? entry.info : undefined;
    if (info === undefined) return;
    const error = (message as { error?: unknown }).error;
    try {
      onSpan(info, entry.start, error, entry.state);
    } catch {}
  };
  const ended = (message: unknown) => {
    if (
      isObject(message) &&
      (Object.hasOwn(message, "error") || Object.hasOwn(message, "result"))
    ) {
      complete(message);
    }
  };
  const subscriber = { started, complete, ended };
  channel.subscribers.add(subscriber);
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    channel.subscribers.delete(subscriber);
    if (channel.subscribers.size === 0) {
      channel.dispose();
      channels.delete(name);
    }
  };
}

interface ChannelSubscriber {
  started: (message: unknown) => void;
  complete: (message: unknown) => void;
  ended: (message: unknown) => void;
}

const MAX_TRACED_CHANNELS = 256;
const channels = new Map<string, ReturnType<typeof subscribeChannel>>();

function subscribeChannel(name: string) {
  const diagnostics = globalThis.process!.getBuiltinModule(
    "node:diagnostics_channel"
  ) as typeof import("node:diagnostics_channel");
  const subscribers = new Set<ChannelSubscriber>();
  const started = (message: unknown) => {
    for (const subscriber of subscribers) subscriber.started(message);
  };
  const completed = (message: unknown) => {
    for (const subscriber of subscribers) subscriber.complete(message);
  };
  const ended = (message: unknown) => {
    for (const subscriber of subscribers) subscriber.ended(message);
  };
  diagnostics.subscribe(`tracing:${name}:start`, started);
  diagnostics.subscribe(`tracing:${name}:asyncEnd`, completed);
  diagnostics.subscribe(`tracing:${name}:end`, ended);
  diagnostics.subscribe(`tracing:${name}:error`, completed);
  return {
    subscribers,
    dispose() {
      diagnostics.unsubscribe(`tracing:${name}:start`, started);
      diagnostics.unsubscribe(`tracing:${name}:asyncEnd`, completed);
      diagnostics.unsubscribe(`tracing:${name}:end`, ended);
      diagnostics.unsubscribe(`tracing:${name}:error`, completed);
    },
  };
}

function isObject(value: unknown): value is object {
  return (typeof value === "object" && value !== null) || typeof value === "function";
}
