import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { promisify } from "node:util";
import { fileURLToPath, pathToFileURL } from "node:url";
import { join } from "pathe";
import { describe, expect, it } from "vitest";
import { build, createNitro } from "../../src/builder.ts";

const fixtureDir = fileURLToPath(new URL("./tracing-exporter-fixture", import.meta.url));
const execute = promisify(execFile);

const driver = `
import { pathToFileURL } from "node:url";
import { join } from "node:path";
const [outputDir, apiURL] = process.argv.slice(2);
const spans = [];
if (apiURL) {
  const api = await import(apiURL);
  api.trace.setGlobalTracerProvider({
    getTracer: () => ({
      startSpan: (name, options) => {
        const span = {
          name, kind: options.kind, attributes: options.attributes,
          startTime: options.startTime, status: undefined, exceptions: [], ended: 0,
          setAttributes(attributes) { this.attributes = attributes; return this; },
          setStatus(status) { this.status = status; return this; },
          recordException(error) { this.exceptions.push(error); },
          end() { this.ended++; },
        };
        spans.push(span);
        return span;
      },
    }),
  });
}
const { app, probe } = await import(pathToFileURL(join(outputDir, "server/index.mjs")).href);
await app.ready;
await app.fetch(new Request("http://localhost/"));
await app.fetch(new Request("http://localhost/?error"));
const beforeClose = [...spans];
await app.hooks?.callHook("close");
await app.hooks?.callHook("close");
await app.fetch(new Request("http://localhost/"));
console.log("NITRO_TRACING_TEST=" + JSON.stringify({
  observations: probe,
  beforeClose,
  afterClose: spans.slice(beforeClose.length),
}));
`;

interface Observation {
  channel: string;
  name: string;
  error?: string;
  state?: string;
}

interface TestSpan {
  name: string;
  kind: number;
  attributes: Record<string, unknown>;
  startTime: [number, number];
  status?: { code: number };
  exceptions: unknown[];
  ended: number;
}

async function productionTrace(
  exporter = "",
  projectDir = fixtureDir,
  disableInstall = false
): Promise<{
  observations: Observation[];
  beforeClose: TestSpan[];
  afterClose: TestSpan[];
  bundle: string;
}> {
  const outputDir = await mkdtemp(join(fixtureDir, ".tracing-output-"));
  try {
    const nitro = await createNitro({
      rootDir: projectDir,
      builder: "vite",
      preset: "standard",
      serverDir: fixtureDir,
      entry: join(fixtureDir, "entry.ts"),
      output: { dir: outputDir },
      tracing: exporter ? { exporter } : {},
      ...(disableInstall ? { deps: { install: false } } : {}),
    });
    await build(nitro);
    await nitro.close();
    const apiURL =
      exporter === "@opentelemetry/api"
        ? pathToFileURL(
            createRequire(join(projectDir, "package.json")).resolve("@opentelemetry/api")
          ).href
        : "";
    const { stdout } = await execute(
      process.execPath,
      ["--input-type=module", "--eval", driver, "-", outputDir, apiURL],
      { cwd: projectDir, timeout: 60_000 }
    );
    const result = JSON.parse(stdout.slice(stdout.indexOf("NITRO_TRACING_TEST=") + 19)) as {
      observations: Observation[];
      beforeClose: TestSpan[];
      afterClose: TestSpan[];
    };
    const bundle = await readFile(join(outputDir, "server/index.mjs"), "utf8");
    return { ...result, bundle };
  } finally {
    await rm(outputDir, { recursive: true, force: true });
  }
}

describe("external tracing production build", () => {
  it("is inert and does not load the optional API by default", async () => {
    const result = await productionTrace();
    expect(result.observations).toEqual([]);
    expect(result.beforeClose).toEqual([]);
    expect(result.afterClose).toEqual([]);
    expect(result.bundle).not.toContain("installOpenTelemetryTracing");
    expect(result.bundle).not.toContain("subscribeTracedChannels");
  }, 120_000);

  it("reports a missing optional API from the application project", async () => {
    const projectDir = await mkdtemp(join(tmpdir(), "nitro-tracing-absent-"));
    try {
      await expect(productionTrace("@opentelemetry/api", projectDir, true)).rejects.toThrow(
        /@opentelemetry\/api.*not installed|not installed.*@opentelemetry\/api/s
      );
    } finally {
      await rm(projectDir, { recursive: true, force: true });
    }
  }, 120_000);

  it("observes custom and built-in signals and unregisters on close", async () => {
    const { observations } = await productionTrace("./exporters/tracer.ts");
    expect(observations).toEqual([
      {
        channel: "app.signal",
        name: "signal",
        state: "application context",
      },
      { channel: "builtin", name: "GET /" },
      {
        channel: "app.signal",
        name: "signal",
        error: "external trace error",
        state: "application context",
      },
      { channel: "builtin", name: "GET /", error: "external trace error" },
    ]);
  }, 120_000);

  it("forwards spans through the application-provided OpenTelemetry API", async () => {
    const { beforeClose, afterClose, bundle } = await productionTrace("@opentelemetry/api");
    expect(bundle).toContain('from "@opentelemetry/api"');
    expect(beforeClose.length).toBeGreaterThanOrEqual(2);
    expect(beforeClose).toEqual(
      expect.arrayContaining([expect.objectContaining({ name: "GET /", ended: 1 })])
    );
    expect(beforeClose.every((span) => span.ended === 1)).toBe(true);
    expect(beforeClose.some((span) => span.status?.code === 2)).toBe(true);
    expect(beforeClose.some((span) => span.exceptions.length > 0)).toBe(true);
    expect(beforeClose.every((span) => span.attributes["http.request.method"] === "GET")).toBe(
      true
    );
    expect(beforeClose.every((span) => Array.isArray(span.startTime))).toBe(true);
    expect(afterClose).toEqual([]);
  }, 120_000);
});
