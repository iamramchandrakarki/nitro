# Firebase Hosting + Cloud Functions

> Deploy Nitro to Firebase Hosting with a Cloud Functions 2nd gen HTTPS function.

**Preset:** `firebase-functions` (or `firebase_functions`)

The `firebase-app-hosting` preset is separate and remains unchanged. See [Firebase App Hosting](/deploy/providers/firebase).

::important
This preset is **not auto-detected**. Set it explicitly. Cloud Functions requires a [Blaze plan](https://firebase.google.com/pricing); free Cloud Functions allocations and usage limits still apply.
::

## Setup

Initialize Firebase in your project root and select a project, Hosting, and Functions. JavaScript is sufficient: Nitro generates the Functions source directory and its `package.json`.

```sh
npx firebase-tools login
npx firebase-tools init hosting functions
```

Select `firebase-functions` in `nitro.config.ts`:

```ts
export default defineNitroConfig({
  preset: "firebase-functions",
  firebaseFunctions: {},
});
```

You can also set `NITRO_PRESET=firebase-functions` instead of changing the config file.

## Build and deploy

```sh
nitro build
nitro deploy
```

If you do not use the Nitro CLI, run `npx firebase-tools deploy --only hosting,functions:server` after building. Review the generated `firebase.json` before deploying. Nitro does not deploy automatically. `.firebaserc` is not generated; Firebase uses your initialized project configuration.

## Configuration

Nitro updates `firebase.json` in the project root on every build:

- `functions.source`: `.output/server`
- `functions.runtime`: `nodejs22`
- `hosting.public`: `.output/public`
- `hosting.cleanUrls`: `true`, unless already configured
- A catch-all `**` rewrite to the Nitro HTTPS function

Existing unrelated Hosting configuration is retained. The output follows custom `output.dir`, `output.serverDir`, and `output.publicDir` settings, using paths relative to the project root. Keep these directories inside the project so the Firebase CLI can deploy them.

The generated `.output/server/package.json` declares `firebase-functions` and `firebase-admin` dependencies. Install them during deployment (for example, `npm --prefix .output/server install` in CI) before running the Functions emulator. Firebase can also install them during `firebase deploy`.

### Function options

```ts
export default defineNitroConfig({
  preset: "firebase-functions",
  firebaseFunctions: {
    serverFunctionName: "nitroApi",
    nodeVersion: "22",
    httpsOptions: {
      region: "europe-west1",
      memory: "512MiB",
      secrets: ["API_SECRET"],
    },
  },
});
```

| Option | Description |
| --- | --- |
| `serverFunctionName` | The exported function name. Defaults to `server`; it must be a valid JavaScript identifier. |
| `nodeVersion` | Firebase Functions Node.js runtime. Supports `"22"` (default) or `"24"`; Firebase does not support Node 20 for new functions. |
| `httpsOptions` | [Gen 2 global HTTPS options](https://firebase.google.com/docs/reference/functions/2nd-gen/node/firebase-functions.https.httpsoptions). Plain JSON values are supported. |
| `hostingSite` | Selects one Hosting site by its `target` in a multi-site configuration. Required when `hosting` contains multiple sites. |

Firebase defaults to `us-central1` when no region is specified. See [supported function locations](https://firebase.google.com/docs/functions/locations).

The `invoker: "public"` option makes the function compatible with Hosting rewrites. Setting it to another value can require Google Cloud IAM authentication and break unauthenticated Hosting requests.

`secrets` names secret bindings, not secret values. Create the values with `npx firebase-tools functions:secrets:set API_SECRET` and grant the runtime service account access. `functions:secrets:set` creates new secret versions; existing secret values remain until explicitly destroyed. Use Firebase environment/secret emulators for local secret overrides; never put secret values in `firebase.json` or Nitro config.

### Multi-site and multiple codebases

For [multi-site Hosting](https://firebase.google.com/docs/hosting/multisite), set `firebaseFunctions.hostingSite` to one Hosting `target`. Exactly one matching entry must exist. Nitro configures only that site and retains the other sites. Separate Firebase Functions [codebases](https://firebase.google.com/docs/functions/organize-functions#group_functions_into_codebases) are not supported by server builds. During static builds, unrelated codebase entries are retained and only the generated `.output/server` entry is removed.

## Preview

Build first, then run the Firebase emulators:

```sh
nitro build
nitro preview
```

Alternatively, run `npx firebase-tools emulators:start --only functions,hosting`. These commands invoke the Firebase CLI with `npx` and may prompt before downloading `firebase-tools` if it is not installed. Secrets used by emulated functions still need local secret bindings.

## Static and prerendered output

[Prerendering](/prerendering) is supported. Public and prerendered assets are copied to `.output/public`; Hosting serves those files before forwarding remaining requests through the catch-all rewrite.

For a fully static site, keep the same preset and set `static: true`. Nitro crawls links by default, writes only public assets, and removes the generated Functions configuration and catch-all function rewrite. The static preview and deploy commands target Hosting only:

```ts
export default defineNitroConfig({
  preset: "firebase-functions",
  static: true,
});
```

Hosting cache behavior can be configured with [route rules](/docs/routing#cache-options) and `firebase.json` headers. Prerendering does not make dynamic pages static unless they are explicitly prerendered or discovered by the crawler.

:read-more{title="Firebase Hosting rewrites to Cloud Functions" to="https://firebase.google.com/docs/hosting/functions"}

### Old v2 options

Nitro v2 used a different preset name and option names such as `gen: 2`. The v3 `firebase-functions` preset always targets Gen 2 and uses `firebaseFunctions.httpsOptions` instead. The Firebase App Hosting preset, `firebase.appHosting` options, and standard Firebase App Hosting environment detection are unchanged.
