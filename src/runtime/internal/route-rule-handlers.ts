import type { RuleHandler } from "h3/rules";
import { createCacheRuleHandler } from "h3/rules";
import { cacheHandlerDefaults } from "#nitro/virtual/cache";
import { defineRouteRuleCachedHandler } from "./_route-rule-cache.ts";

// Keep cache rules tree-shakeable for apps that use only other rules.
export const cache: RuleHandler<"cache"> = /* @__PURE__ */ createCacheRuleHandler({
  shouldBypass: (event) =>
    (event.req.method !== "GET" && event.req.method !== "HEAD") || event.req.headers.has("range"),
  defineCachedHandler: defineRouteRuleCachedHandler,
  defaults: {
    group: "nitro/route-rules",
    ...cacheHandlerDefaults,
  },
});
