import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { resolve } from "pathe";
import { registerExternalEnvironmentBuild } from "nitro/vite";

const { createBuilder } = await import(process.env.NITRO_VITE_PKG || "vite");
const rootDir = resolve(import.meta.dirname);
const outputDir = resolve(rootDir, process.env.NITRO_TEST_OUTPUT_DIR || ".output");
const outputHTML = resolve(outputDir, "public/index.html");
const outputManifest = resolve(outputDir, "public/.vite/manifest.json");
const serverEntry = resolve(outputDir, "server/index.mjs");
const preservedFile = resolve(outputDir, "server/client-preparation-sentinel");
const parentPreparedFile = resolve(outputDir, "server/default-preparation-sentinel");

if (process.env.NITRO_TEST_EXTERNAL_CLIENT) {
  await runClient().catch(async (error) => {
    if (!process.env.NITRO_TEST_EXTERNAL_FAILURE) {
      throw error;
    }
    await new Promise((resolve, reject) => {
      process.send({ type: "failed", error: error.message }, (sendError) =>
        sendError ? reject(sendError) : resolve()
      );
    });
    process.exitCode = 1;
    process.disconnect();
  });
} else {
  await runMain();
}

async function runMain() {
  let client;
  let clientExited;
  let mainBuild;
  let externalFinished = false;
  let externalHTML;
  let ssrFinished = false;
  const ssrBuilt = Promise.withResolvers();
  const buildCalls = [];

  try {
    client = fork(resolve(rootDir, "process.mjs"), {
      env: { ...process.env, NITRO_TEST_EXTERNAL_CLIENT: "1" },
      stdio: ["ignore", "inherit", "inherit", "ipc"],
    });
    clientExited = watchClientExit(client);
    clientExited.catch(() => {});
    const clientReady = clientMessage(client, "ready");
    clientReady.catch(() => {});
    const clientWaiting = clientMessage(client, "waiting");
    clientWaiting.catch(() => {});
    const externalFailure = process.env.NITRO_TEST_EXTERNAL_FAILURE;
    const clientBuilt = Promise.race([
      clientMessage(client, "built"),
      clientMessage(client, "failed").then((message) => {
        throw new Error(message.error);
      }),
    ]);

    const builder = await createBuilder({
      root: rootDir,
      configFile: resolve(rootDir, "vite.config.ts"),
      logLevel: "silent",
      plugins: [
        {
          name: "external-build-test:root-framework",
          applyToEnvironment: (environment) => environment.name === "client",
          buildApp: {
            order: "pre",
            async handler(rootBuilder) {
              const originalClient = rootBuilder.environments.client;
              const registration = registerExternalEnvironmentBuild(
                originalClient,
                clientBuilt.then((message) => {
                  externalHTML = message.html;
                  externalFinished = true;
                })
              );
              assert.equal(typeof registration.environment.isBuilt, "boolean");
              assert.equal(registration.environment.isBuilt, true);
              assert.equal(originalClient.isBuilt, false);
              assert.equal(rootBuilder.environments.client, registration.environment);
              assert.equal(rootBuilder.environments.ssr.isBuilt, false);
              await mkdir(resolve(outputDir, "server"), { recursive: true });
              await writeFile(preservedFile, "preserve in the client preparation");
              client.send("prepared");
            },
          },
        },
      ],
    });

    const nitroAPI = builder.config.plugins.find((plugin) => plugin.name === "nitro").api;
    nitroAPI.nitro.hooks.hook("vite:compile:before", () => {
      assert.equal(ssrFinished, true);
      assert.equal(externalFinished, true);
      assert.equal(existsSync(preservedFile), true);
    });

    const build = builder.build.bind(builder);
    builder.build = async (environment) => {
      buildCalls.push(environment.name);
      const result = await build(environment);
      if (environment.name === "ssr") {
        assert.equal(existsSync(parentPreparedFile), false);
        ssrFinished = true;
        ssrBuilt.resolve();
      }
      return result;
    };

    await mkdir(resolve(outputDir, "server"), { recursive: true });
    await writeFile(parentPreparedFile, "remove in the default preparation");
    await clientReady;
    mainBuild = builder.buildApp();
    await Promise.race([
      Promise.all([clientWaiting, ssrBuilt.promise]),
      mainBuild.then(
        () => {
          throw new Error("The main build finished before the delayed external client output.");
        },
        (error) => {
          throw error;
        }
      ),
    ]);

    assert.equal(existsSync(outputHTML), false);
    assert.equal(existsSync(outputManifest), false);
    assert.equal(existsSync(serverEntry), false);
    assert.equal(existsSync(parentPreparedFile), false);
    assert.equal(existsSync(preservedFile), true);
    client.send("release");

    if (externalFailure) {
      await assert.rejects(mainBuild, (error) => {
        assert.ok(error.message.includes(externalFailure));
        return true;
      });
      await assert.rejects(clientExited, /exited unexpectedly \(1\)/);
      assert.equal(externalFinished, false);
      assert.equal(existsSync(outputHTML), false);
      assert.equal(existsSync(outputManifest), false);
      assert.equal(existsSync(serverEntry), false);
      assert.equal(existsSync(preservedFile), true);
      return;
    }

    await mainBuild;
    await clientExited;
    assert.equal(externalFinished, true);
    assert.deepEqual(
      buildCalls.filter((name) => name === "client"),
      []
    );
    assert.equal(buildCalls.filter((name) => name === "ssr").length, 1);
    assert.equal(buildCalls.filter((name) => name === "nitro").length, 1);
    assert.equal(typeof externalHTML, "string");
    assert.equal(existsSync(serverEntry), true);
    assert.equal(existsSync(preservedFile), true);

    const manifest = JSON.parse(await readFile(outputManifest, "utf8"));
    const entry = manifest["index.html"];
    assert.ok(entry);
    assert.match(entry.file, /^assets\/index-.+\.js$/);
    assert.equal(entry.css.length, 1);
    assert.match(entry.css[0], /^assets\/index-.+\.css$/);
    assert.ok(existsSync(resolve(outputDir, "public", entry.file)));
    assert.ok(existsSync(resolve(outputDir, "public", entry.css[0])));

    const { default: server } = await import(pathToFileURL(serverEntry).href);
    const response = await server.fetch(new Request("http://localhost/"));
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type"), /^text\/html/);
    const responseHTML = await response.text();
    assert.equal(
      responseHTML,
      externalHTML.replace("<!--ssr-outlet-->", "<main>server and external client built</main>")
    );
    assert.ok(responseHTML.includes(entry.file));
    assert.ok(responseHTML.includes(entry.css[0]));
    assert.ok(responseHTML.includes("<title>external client build</title>"));
    assert.equal(existsSync(preservedFile), true);
  } finally {
    if (client && client.exitCode === null && client.signalCode === null) {
      if (client.connected) {
        client.send("release");
        client.disconnect();
      }
      client.kill("SIGTERM");
      await clientExited?.catch(() => {});
    }
    await mainBuild?.catch(() => {});
  }
}

async function runClient() {
  const prepared = Promise.withResolvers();
  const release = Promise.withResolvers();
  process.on("message", (message) => {
    if (message === "prepared") prepared.resolve();
    if (message === "release") release.resolve();
  });
  const builder = await createBuilder({
    root: rootDir,
    configFile: resolve(rootDir, "vite.config.ts"),
    logLevel: "silent",
    plugins: [
      {
        name: "external-build-test:delay-client-output",
        applyToEnvironment: (environment) => environment.name === "client",
        buildApp: {
          order: "pre",
          async handler(rootBuilder) {
            process.send({ type: "ready" });
            await prepared.promise;
            assert.equal(existsSync(preservedFile), true);
            await rootBuilder.build(rootBuilder.environments.client);
          },
        },
        generateBundle: {
          async handler() {
            assert.equal(existsSync(preservedFile), true);
            assert.equal(existsSync(serverEntry), false);
            process.send({ type: "waiting" });
            await release.promise;
            if (process.env.NITRO_TEST_EXTERNAL_FAILURE) {
              throw new Error(process.env.NITRO_TEST_EXTERNAL_FAILURE);
            }
          },
        },
      },
    ],
  });
  await builder.buildApp();
  assert.equal(existsSync(preservedFile), true);
  const html = await readFile(outputHTML, "utf8");
  const manifest = JSON.parse(await readFile(outputManifest, "utf8"));
  assert.ok(manifest["index.html"].file);
  assert.equal(manifest["index.html"].css.length, 1);
  await new Promise((resolve, reject) => {
    process.send({ type: "built", html }, (error) => (error ? reject(error) : resolve()));
  });
  process.disconnect();
}

function clientMessage(client, type) {
  return new Promise((resolve, reject) => {
    const onMessage = (message) => {
      if (message?.type !== type) return;
      cleanup();
      resolve(message);
    };
    const onError = (error) => {
      cleanup();
      reject(error);
    };
    const onExit = (code, signal) => {
      cleanup();
      reject(new Error(`Client exited before ${type} (${code ?? signal}).`));
    };
    const cleanup = () => {
      client.off("message", onMessage);
      client.off("error", onError);
      client.off("exit", onExit);
    };
    client.on("message", onMessage);
    client.on("error", onError);
    client.on("exit", onExit);
  });
}

function watchClientExit(client) {
  return new Promise((resolve, reject) => {
    client.once("error", reject);
    client.once("exit", (code, signal) => {
      if (code === 0) resolve();
      else reject(new Error(`Client process exited unexpectedly (${code ?? signal}).`));
    });
  });
}
