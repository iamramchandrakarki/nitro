import { describe, expect, it } from "vitest";

type Fetch = (
  url: string,
  opts?: RequestInit
) => Promise<{
  status: number;
  data: any;
  headers?: Headers | Record<string, string | string[]>;
}>;

export function testRouteAccess(ctx: { fetch: Fetch }) {
  describe("route access rules", () => {
    it("denies an internal-only route to external callers", async () => {
      expect((await ctx.fetch("/rules/access")).status).toBe(404);
      expect((await ctx.fetch("/private/nested/route")).status).toBe(404);
    });

    it("allows internal-only routes through serverFetch", async () => {
      const res = await ctx.fetch("/rules/fetch-internal");
      expect(res.status).toBe(200);
      expect(res.data).toBe("ok");
    });

    it("allows only external requests to an external-only route", async () => {
      const external = await ctx.fetch("/rules/access-external");
      expect(external.status).toBe(200);
      expect(external.data).toBe("ok");
      expect((await ctx.fetch("/rules/fetch-access-external")).status).toBe(404);
    });

    it("denies an inherited restriction and allows its reset", async () => {
      expect((await ctx.fetch("/rules/access-inherit/child")).status).toBe(404);
      const reset = await ctx.fetch("/rules/access-inherit/reset");
      expect(reset.status).toBe(200);
      expect(reset.data).toBe("Reset static asset!");
      expect((await ctx.fetch("/rules/access-inherit")).status).toBe(404);
    });

    it("denies arbitrary protected public assets to external callers", async () => {
      for (const method of ["GET", "HEAD"]) {
        const res = await ctx.fetch("/access-assets/private/protected.txt", { method });
        expect(res.status).toBe(404);
        expect(res.data).not.toContain("internal static asset");

        for (const name of ["x-nitro-internal", "x-nitro-is-subrequest", "x-nitro-is-internal"]) {
          expect(
            (
              await ctx.fetch("/access-assets/private/protected.txt", {
                method,
                headers: { [name]: "true" },
              })
            ).status
          ).toBe(404);
        }
      }
    });

    it("denies protected assets before conditional requests or range reads", async () => {
      const res = await ctx.fetch("/access-assets/private/protected.txt", {
        headers: { "if-none-match": "*", range: "bytes=0-7" },
      });
      expect(res.status).toBe(404);
      expect(res.data).not.toContain("internal");
      const headers = new Headers(res.headers as HeadersInit);
      expect(headers.get("etag")).toBeNull();
      expect(headers.get("content-range")).toBeNull();
    });

    it("serves protected public assets to internal requests with static metadata and ranges", async () => {
      const res = await ctx.fetch("/rules/fetch-access-asset");
      expect(res.status).toBe(200);
      expect(res.data.status).toBe(206);
      expect(res.data.body).toBe("internal");
      expect(res.data.contentType).toBe("text/plain; charset=utf-8");
      expect(res.data.contentRange).toBe("bytes 0-7/22");
    });

    it("serves external-only protected public assets to external requests", async () => {
      const res = await ctx.fetch("/access-internal.txt", {
        headers: { range: "bytes=0-7" },
      });
      expect(res.status).toBe(206);
      expect(res.data).toBe("internal");
      const headers = new Headers(res.headers as HeadersInit);
      expect(headers.get("content-type")).toMatch(/text\/plain/);
      expect(headers.get("content-range")).toBe("bytes 0-7/22");
    });

    it("allows reset and unrestricted public assets", async () => {
      const reset = await ctx.fetch("/access-assets/public/reset.txt");
      expect(reset.status).toBe(200);
      expect(reset.data).toBe("Reset static asset!\n");
      expect((await ctx.fetch("/foo.css")).status).toBe(200);
    });
  });
}
