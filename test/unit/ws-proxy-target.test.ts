import { describe, expect, it } from "vitest";
import {
  resolveWebSocketProxyTarget,
  type WebSocketProxyRequest,
} from "../../src/runtime/internal/ws-proxy-target.ts";

const resolve = (url: string, to: string, base?: string) => {
  const parsed = new URL(url);
  const request: WebSocketProxyRequest = {
    url,
    path: new URL(url).pathname,
    search: parsed.search,
  };
  return resolveWebSocketProxyTarget(request, { options: { to, base } });
};

describe("WebSocket proxy target resolution", () => {
  it("maps HTTP to WebSocket schemes and preserves tails, encoded paths and queries", () => {
    expect(
      resolve(
        "http://localhost/socket/a%2Fb?request=1%2F2",
        "http://example.com/upstream/**?target=known",
        "/socket"
      )
    ).toEqual({
      type: "external",
      href: "ws://example.com/upstream/a%2Fb?target=known&request=1%2F2",
      headers: undefined,
    });
    expect(
      resolve("http://localhost/socket/a", "https://example.com/upstream/**", "/socket")
    ).toMatchObject({
      type: "external",
      href: "wss://example.com/upstream/a",
    });
  });

  it("supports relative targets and dynamic route scopes", () => {
    expect(resolve("http://localhost/socket/test?value=1", "/local/**", "/socket")).toMatchObject({
      type: "internal",
      href: "/local/test?value=1",
    });
    expect(
      resolve("http://localhost/tenant/a/leaf", "ws://example.com/echo/**", "/tenant/:id")
    ).toMatchObject({
      href: "ws://example.com/echo/leaf",
    });
  });

  it("rejects unsupported, missing and malformed targets without exposing them", () => {
    for (const target of [
      "",
      "ftp://example.com/socket",
      "http://[invalid",
      "//example.com/socket",
      "$NO_VALUE",
    ]) {
      const result = () => resolve("http://localhost/socket/test", target as string, "/socket");
      expect(result).toThrowError(expect.objectContaining({ status: 400 }));
      expect(result).not.toThrowError(/Invalid URL|NO_VALUE|example\.com/);
    }
  });

  it.each([
    "/socket/%2e%2e/outside",
    "/socket/%252e%252e/outside",
    "/socket/%2e%2e%2foutside",
    "/socket/%2e%2e%5coutside",
  ])("rejects encoded path traversal: %s", (url) => {
    const request = new URL(`http://localhost${url}`);
    expect(() =>
      resolveWebSocketProxyTarget(
        { url: request.href, path: url, search: "" },
        { options: { to: "http://example.com/upstream/**", base: "/socket" } }
      )
    ).toThrowError(expect.objectContaining({ status: 400 }));
  });

  it("does not trust an invalid or scope-changing target", () => {
    expect(() =>
      resolve("http://localhost/socket/test", "http://example.com/../outside/**", "/socket")
    ).toThrowError(expect.objectContaining({ status: 400 }));
    expect(() =>
      resolve("http://localhost/socket/**", "http://example.com/upstream/**", "/socket/:id+")
    ).toThrowError(expect.objectContaining({ status: 400 }));
  });
});
