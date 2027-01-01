import type { NitroConfig, Nitro, NitroOptions, NitroRuntimeConfigSchema } from "nitro/types";
import { loadOptions } from "../../src/config/loader.ts";
import { resolveRuntimeConfigOptions } from "../../src/config/resolvers/runtime-config.ts";
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { join, dirname } from "pathe";
import { z } from "zod";
import { afterEach, describe, expect, it } from "vitest";
import runtimeConfigTemplate from "../../src/build/virtual/runtime-config.ts";

const tempDirs: string[] = [];

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

const pkgDir = dirname(fileURLToPath(import.meta.resolve("nitro/package.json")));
const zodPath = fileURLToPath(import.meta.resolve("zod"));

describe("runtimeConfigSchema", () => {
  it("fails startup with a redacted nested issue path", async () => {
    const error: unknown = await load({
      runtimeConfig: { database: { url: "super-secret" } },
      runtimeConfigSchema: z.object({ database: z.object({ url: z.url() }) }),
    }).catch((error: Error) => error);

    expect(error).toBeInstanceOf(Error);
    if (!(error instanceof Error)) {
      throw error;
    }
    expect(error.message).toContain("Invalid runtime config (zod)");
    expect(error.message).toContain("database.url");
    expect(error.message).toContain("URL");
    expect(error.message).not.toContain("super-secret");
    expect(error.message).not.toContain('"value"');
    expect(error.cause).toBeUndefined();
  });

  it("allows an absent optional nested section", async () => {
    const schema: NitroRuntimeConfigSchema = z.object({
      service: z.optional(z.object({ token: z.string().min(1) })),
    });
    const options = await load({
      runtimeConfig: { app: { baseURL: "/app/" } },
      runtimeConfigSchema: schema,
    });

    expect(options.runtimeConfig.app.baseURL).toBe("/app/");
    expect(options.runtimeConfig.service).toBeUndefined();
  });

  it("validates environment overrides after loading dotenv", async () => {
    const rootDir = await createRootDir(
      "NITRO_DATABASE_URL=not-a-url\nNITRO_SERVICE_TOKEN=from-file\nNITRO_SERVICE_ENDPOINT=from-file\n",
      {
        "nitro.config.ts": `import { defineConfig } from "nitro/config";
import { z } from "zod";
export default defineConfig({
  runtimeConfig: {
    service: { token: "bundled", endpoint: "bundled" },
    database: { url: "https://bundled.example.com" },
  },
  runtimeConfigSchema: z.object({
    service: z.object({ token: z.string(), endpoint: z.url() }),
    database: z.object({ url: z.url() }),
  }),
});
`,
      }
    );

    await expect(load({ rootDir }, { dotenv: true })).rejects.toThrow(
      /service\.endpoint[\s\S]*database\.url/
    );
  });

  it("validates file schemas after dotenv and nested env overrides", async () => {
    const rootDir = await createRootDir(
      "NITRO_SERVICE_TOKEN=from-file\nNITRO_SERVICE_ENDPOINT=https://file.example.com\n",
      {
        "nitro.config.ts": `import { defineConfig } from "nitro/config";
import { z } from "zod";
export default defineConfig({
  runtimeConfig: {
    service: { token: "bundled", endpoint: "https://bundled.example.com" },
  },
  runtimeConfigSchema: z.object({
    service: z.object({ token: z.string(), endpoint: z.url() }),
  }),
});
`,
      }
    );

    const options = await load({ rootDir }, { dotenv: true });
    expect(options.runtimeConfig).toMatchObject({
      service: { token: "bundled", endpoint: "https://bundled.example.com" },
    });
    expect(JSON.stringify(options.runtimeConfig)).not.toMatch(/standard|runtimeConfigSchema/);
    expect(options.runtimeConfigSchema).toBeDefined();
  });

  it("validates the expanded final value using the runtime environment map", async () => {
    await expect(
      load({
        env: { NITRO_SERVICE_TOKEN: "from-env" },
        runtimeConfig: { service: { token: "{{NITRO_SERVICE_TOKEN}}" } },
        runtimeConfigSchema: z.object({
          service: z.object({ token: z.literal("from-file") }),
        }),
      })
    ).rejects.toThrow(/service\.token/);
  });

  it("applies production and development overrides before validation", async () => {
    const config: NitroConfig & {
      env: Record<string, string | undefined>;
    } = {
      env: { NITRO_SERVICE_TOKEN: "from-env" },
      runtimeConfig: {
        service: { token: "from-config" },
        mode: "base",
        both: "base",
      },
      $production: { runtimeConfig: { mode: "production", both: "production" } },
      $development: { runtimeConfig: { mode: "development" } },
      $env: { development: { runtimeConfig: { both: "$development" } } },
      runtimeConfigSchema: z.object({
        service: z.object({ token: z.literal("from-env") }),
        mode: z.string(),
        both: z.string(),
      }),
    };

    await expect(load(config)).resolves.toBeDefined();
    await expect(
      load(
        {
          ...config,
          runtimeConfigSchema: z.object({
            service: z.object({ token: z.literal("from-env") }),
            mode: z.literal("development"),
            both: z.literal("$development"),
          }),
        },
        { dev: true }
      )
    ).resolves.toBeDefined();
  });

  it("supports a custom c12 envName and runtime envPrefix", async () => {
    const options = await load(
      {
        env: {
          CUSTOM_SERVICE_TOKEN: "from-custom-prefix",
          NITRO_SERVICE_TOKEN: "from-custom-prefix",
        },
        runtimeConfig: {
          nitro: { envPrefix: "CUSTOM_" },
          service: { token: "fallback" },
          environment: "base",
        },
        $test: { runtimeConfig: { environment: "test" } },
        runtimeConfigSchema: z.object({
          service: z.object({ token: z.literal("from-custom-prefix") }),
          environment: z.literal("test"),
        }),
      },
      { envName: "test" }
    );
    expect(options.runtimeConfig.service.token).toBe("fallback");
    expect(options.runtimeConfig.environment).toBe("test");
  });

  it("preserves primary environment variable precedence over an alternate prefix", async () => {
    await expect(
      load({
        env: {
          NITRO_SERVICE_TOKEN: "from-primary-prefix",
          CUSTOM_SERVICE_TOKEN: "from-alt-prefix",
        },
        runtimeConfig: {
          nitro: { envPrefix: "CUSTOM_" },
          service: { token: "fallback" },
        },
        runtimeConfigSchema: z.object({
          service: z.object({ token: z.literal("from-primary-prefix") }),
        }),
      })
    ).resolves.toBeDefined();
  });

  it("does not serialize the schema or change bundled defaults", async () => {
    const schema = z.object({
      service: z.object({ token: z.string().min(1) }),
    });
    const runtimeConfig = {
      service: { token: "bundled-default" },
      public: { siteUrl: "https://example.com" },
    };
    const options = await load({
      env: { NITRO_SERVICE_TOKEN: "runtime-secret" },
      runtimeConfig,
      runtimeConfigSchema: schema,
    });
    const output = runtimeConfigTemplate({ options } as Nitro).template();

    expect(output).not.toContain("runtime-secret");
    expect(output).not.toMatch(/~standard|ZodObject|\.validate\(/);
    expect(JSON.parse(output.match(/= (.*);/)![1])).toMatchObject(runtimeConfig);
    expect(options.runtimeConfigSchema).toBeDefined();
    expect(options._config.runtimeConfigSchema).toBeDefined();
    expect(options._c12.config.runtimeConfigSchema).toBeDefined();
  });

  it("preserves schema sources across repeated resolution", async () => {
    let validations = 0;
    const schema: NitroRuntimeConfigSchema = {
      "~standard": {
        version: 1,
        vendor: "test",
        validate: (value) => {
          validations++;
          return { value };
        },
      },
    };
    const options = {
      runtimeConfig: { service: { token: "bundled-default" } },
      runtimeConfigSchema: schema,
      _config: { runtimeConfigSchema: schema },
      _c12: {
        config: { runtimeConfigSchema: schema },
        layers: [{ config: { runtimeConfigSchema: schema } }],
      },
      layers: [{ config: { runtimeConfigSchema: schema } }],
    } as unknown as NitroOptions;

    await resolveRuntimeConfigOptions(options);
    await resolveRuntimeConfigOptions(options);

    const sources = [
      options,
      options._config,
      options._c12.config,
      ...options._c12.layers!.map((layer) => layer.config),
      ...options.layers!.map((layer) => layer.config),
    ];
    for (const source of sources) {
      expect(source?.runtimeConfigSchema).toBe(schema);
    }
    expect(validations).toBe(2);
  });

  it("validates parsed transforms on every resolution without replacing runtime config", async () => {
    let validations = 0;
    const options = {
      runtimeConfig: { service: { token: "bundled-default" } },
      runtimeConfigSchema: z.object({
        service: z.object({
          token: z.string().transform((value) => {
            validations++;
            return value.toUpperCase();
          }),
        }),
      }),
    } as unknown as NitroOptions;

    await resolveRuntimeConfigOptions(options);
    await resolveRuntimeConfigOptions(options);

    expect(validations).toBe(2);
    expect(options.runtimeConfig.service.token).toBe("bundled-default");
  });

  it("rejects Promise-based validation", async () => {
    await expect(
      load({
        runtimeConfig: {},
        runtimeConfigSchema: {
          "~standard": {
            version: 1,
            vendor: "test",
            validate: async () => ({ value: {} }),
          },
        },
      })
    ).rejects.toThrow("must be synchronous");
  });

  it("does not silently accept invalid Standard Schemas", async () => {
    const schema = {} as NitroRuntimeConfigSchema;
    await expect(load({ runtimeConfig: {}, runtimeConfigSchema: schema })).rejects.toThrow(
      "must be a Standard Schema"
    );
  });
});

async function createRootDir(dotenvSource: string, files: Record<string, string> = {}) {
  const rootDir = await mkdtemp(join(tmpdir(), "nitro-runtime-config-schema-"));
  tempDirs.push(rootDir);
  await mkdir(join(rootDir, "node_modules"), { recursive: true });
  await symlink(pkgDir, join(rootDir, "node_modules/nitro"), "junction");
  await writeFile(join(rootDir, ".env"), dotenvSource);
  await Promise.all(
    Object.entries(files).map(([name, source]) => writeFile(join(rootDir, name), source))
  );
  return rootDir;
}

async function load(
  config: NitroConfig & { env?: Record<string, string | undefined> },
  options: { dev?: boolean; dotenv?: boolean; envName?: string } = {}
) {
  const { env, dev, ...configWithoutTestEnv } = config;
  const previousEnv = process.env;
  process.env = Object.fromEntries(
    Object.entries({ ...previousEnv, ...env }).filter(([key]) => !key.startsWith("NITRO_"))
  );
  Object.assign(process.env, env);
  try {
    return await loadOptions(
      { preset: "node-server", dev: false, ...options, ...configWithoutTestEnv },
      {
        dotenv: options.dotenv ?? false,
        c12: {
          envName: options.envName,
          jitiOptions: { alias: { zod: zodPath } },
        },
      }
    );
  } finally {
    process.env = previousEnv;
  }
}
