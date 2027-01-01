declare module "#nitro-internal/virtual/firebase-functions" {
  export const httpsOptions: Record<string, unknown>;
  export function onRequest<
    Handler extends (
      request: import("node:http").IncomingMessage,
      response: import("node:http").ServerResponse
    ) => unknown,
  >(options: Record<string, unknown>, handler: Handler): Handler;
}
