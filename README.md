# alchemy-ext

Community [Alchemy](https://alchemy.run) providers, built on the [Distilled](https://github.com/alchemy-run/distilled) Effect SDKs. They live here until they are proposed upstream to [alchemy-run/alchemy](https://github.com/alchemy-run/alchemy); if upstream ships its own provider for a service first, we switch to it and delete ours.

| Package | Resources |
| --- | --- |
| [`@thomasfosterau/alchemy-posthog`](./packages/posthog) | Project, ProjectSecretApiKey, ReverseProxy, FeatureFlag, Experiment, EarlyAccessFeature, Survey, Action, Cohort, Insight, Dashboard, Annotation, Endpoint, WarehouseView, HogFunction, BatchExport |
| [`@thomasfosterau/alchemy-sentry`](./packages/sentry) | `Sentry.Team`, `Sentry.Project`, `Sentry.ClientKey` |
| [`@thomasfosterau/alchemy-npm`](./packages/npm) | `NPM.TrustedPublisher`, `NPM.PackageAccess`, `NPM.TeamPackageAccess` |

## Using a provider

```typescript
// alchemy.run.ts
import * as Alchemy from "alchemy";
import * as PostHog from "@thomasfosterau/alchemy-posthog";
import * as Sentry from "@thomasfosterau/alchemy-sentry";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

export default Alchemy.Stack(
  "App",
  {
    providers: Layer.mergeAll(PostHog.providers(), Sentry.providers()),
    state: Alchemy.localState(),
  },
  Effect.gen(function* () {
    const project = yield* Sentry.Project("Api", {
      organization: "acme",
      teams: ["backend"],
      platform: "node",
    });
    const key = yield* Sentry.ClientKey("ApiKey", {
      organization: "acme",
      project: project.slug,
    });
    yield* PostHog.FeatureFlag("NewCheckout", {
      project: 12345,
      key: "new-checkout",
      conditions: [{ rolloutPercentage: 20 }],
    });
    return { dsn: key.dsn };
  }),
);
```

Each package registers an auth provider, so `alchemy profile edit` can store its credentials, and each reads the usual environment variables in CI (`POSTHOG_API_KEY`, `SENTRY_AUTH_TOKEN`, `NPM_TOKEN`).

## Layout

The packages follow upstream Alchemy's provider conventions so they can move into `alchemy-run/alchemy/packages/*` unchanged:

- One file per resource: the `Resource` contract, JSDoc (the API reference is generated from it) and its `Provider.effect` provider.
- Providers use Distilled's typed errors (`Effect.catchTag("NotFound", ...)`), and `reconcile` is a single observe, ensure, sync flow.
- `Providers.ts` wires the provider collection, retry policy, credentials and auth provider; `Contributions.ts` registers the auth provider with the CLI.
- Versions of `alchemy`, `effect` and `@distilled.cloud/*` track upstream's catalog (see `pnpm-workspace.yaml`).

## Development

```sh
pnpm install
pnpm typecheck   # tsc -b over the packages, plus the test suites
pnpm lint
pnpm fmt
```

The tests under `packages/*/test` are live: they deploy real resources, as upstream's integration tests do, and skip themselves unless the environment variables they document are set. Run one package's suite with `pnpm --filter @thomasfosterau/alchemy-sentry test`.

## License

Apache-2.0, the same licence as upstream Alchemy. See [LICENSE](./LICENSE).
