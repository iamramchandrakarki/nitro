/**
 * @experimental Subscribe to normalized built-in or explicitly described
 * application channels, with an idempotent subscription disposer.
 */
export { subscribeTracedChannel, subscribeTracedChannels } from "./internal/telemetry/subscribe.ts";

export type { SpanSink, SubscribeTracedChannelsOptions } from "./internal/telemetry/subscribe.ts";
export type {
  ChannelDescriber,
  IAnyValue,
  IKeyValue,
  SpanInfo,
} from "./internal/telemetry/types.ts";
