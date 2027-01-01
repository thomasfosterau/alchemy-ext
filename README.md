# alchemy-ext

Community [Alchemy](https://alchemy.run) providers, built on the [Distilled](https://github.com/alchemy-run/distilled) Effect SDKs. They live here until they are proposed upstream to [alchemy-run/alchemy](https://github.com/alchemy-run/alchemy); where upstream has its own provider for a service, our package re-exports it and adds what it lacks, so one import covers both.

| Package | Resources |
| --- | --- |
| [`@thomasfosterau/alchemy-posthog`](./packages/posthog) | Project, ProjectSecretApiKey, ReverseProxy, FeatureFlag, Experiment, EarlyAccessFeature, Survey, Action, Cohort, Insight, Dashboard, Annotation, Endpoint, WarehouseView, HogFunction, BatchExport |
| [`@thomasfosterau/alchemy-sentry`](./packages/sentry) | Team, Project, ClientKey, Member, TeamMembership, CronMonitor, MetricMonitor, Alert, Dashboard, ServiceHook, InboundFilter, ProjectOwnership |
| [`@thomasfosterau/alchemy-npm`](./packages/npm) | TrustedPublisher, PackageAccess, Team, TeamMember, TeamPackageAccess, OrgMember, DistTag, PackageOwner, PackageDeprecation, AccessToken |
| [`@thomasfosterau/alchemy-github`](./packages/github) | Everything in `@alchemy.run/github`, plus SecuritySettings, ActionsPermissions |
| [`@thomasfosterau/alchemy-doppler`](./packages/doppler) | Everything in `@alchemy.run/doppler`, plus Project, Environment, Config, Secret, ServiceAccount, ServiceAccountIdentity, ProjectMember |
| [`@thomasfosterau/alchemy-planetscale`](./packages/planetscale) | Everything in `@alchemy.run/planetscale`, plus OidcTrust |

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

The packages follow upstream Alchemy's provider conventions so their sources can move into `alchemy-run/alchemy/packages/*` unchanged:

- One file per resource: the `Resource` contract, JSDoc (the API reference is generated from it) and its `Provider.effect` provider.
- Providers use Distilled's typed errors (`Effect.catchTag("NotFound", ...)`), and `reconcile` is a single observe, ensure, sync flow.
- `Providers.ts` wires the provider collection, retry policy, credentials and auth provider; `Contributions.ts` registers the auth provider with the CLI.
- Versions of `alchemy`, `effect` and `@distilled.cloud/*` track upstream's catalog (see `pnpm-workspace.yaml`).

## Development

The repository uses [Vite+](https://viteplus.dev) (`vp`) for formatting, linting, type checking and running tasks across the workspace. Install it with `curl -fsSL https://vite.plus | bash`, or use the local copy through `pnpm exec vp`.

```sh
vp install        # pnpm install, plus the pre-commit hook (`vp staged`)
vp check          # oxfmt, type-aware oxlint and type checks, configured in vite.config.ts
vp check --fix    # the same, fixing what it can
vp run -r build   # tsc -b in every package
vp test run       # every package's test suite, on Node
vp run ci         # everything CI runs, in order
```

Each package keeps upstream Alchemy's build script (`tsc -b`) and has no Vite+ dependency; Vite+ only lives at the root. The tests use upstream's Vitest adapter (`@alchemy.run/test/Vitest`), where upstream's own suites use its Bun runner, so moving a package upstream means swapping its test imports.

`vp run ci` runs only each package's offline/mocked files, selected explicitly in `scripts/test-packages.mjs`; live credentials therefore cannot switch those suites off or make unauthenticated CI deploy real resources. The script fails if a package passes no tests or reports a skip. Run one package's complete suite with `vp test run packages/sentry`.

`node scripts/test-packages.mjs --live` selects only the live files, validates all their required variables before running anything, and fails on any skip. `.github/workflows/live.yml` runs this weekly and on demand with the protected `live-tests` environment. Configure the variables and secrets listed there for dedicated sandbox accounts; npm uses `NPM_OTP_SECRET` (a base32 TOTP seed) so scheduled runs can generate fresh one-time passwords.

## Publishing and npm resources

The npm side of the repository is itself managed with Alchemy and `@thomasfosterau/alchemy-npm`, in [`infra/alchemy.run.ts`](./infra/alchemy.run.ts). For every public package in `packages/` it sets up:

- an `NPM.TrustedPublisher` for `.github/workflows/release.yml` in the `release` environment, so releases publish from GitHub Actions with OIDC and no npm token;
- an `NPM.PackageAccess` that requires 2FA to publish and refuses tokens that bypass it;
- read-write `NPM.TeamPackageAccess` for the `alchemy-maintainers` team in the `thomasfosterau` organization.

Deploying needs an npm token (`NPM_TOKEN`, or `alchemy profile edit`) and one-time passwords, which it asks for in the terminal or reads from `NPM_OTP`. State is kept locally in `infra/.alchemy`, which is gitignored, so deploy from a machine that keeps it (or copy it somewhere safe after deploying).

```sh
cd infra
pnpm run plan     # alchemy plan
pnpm run deploy   # alchemy deploy
```

### Releases

Releases use [Changesets](https://github.com/changesets/changesets), as in the other `@thomasfosterau` libraries. All public packages version together.

1. A change to a published package's behaviour or its `.d.ts` carries a changeset (`vp exec changeset`).
2. On a push to `trunk`, the **Release** workflow opens or updates the `chore: version packages` pull request. This needs **Settings → Actions → General → Allow GitHub Actions to create and approve pull requests**.
3. Merging that pull request builds and packs each package whose version isn't on npm yet, publishes the verified tarballs with the OIDC token in the protected `release` environment, then signs the tags in a job holding only `id-token` and pushes them and creates the GitHub releases in a job holding only `contents: write`. No other commit publishes, so never edit a `version` by hand.

`vp run release:pack` builds and packs the same tarballs into `release/` without publishing.

For a new package, deploy `infra/alchemy.run.ts` as above before its first release: npm only accepts a trusted publisher for a package that already exists, so the deploy publishes an empty `0.0.0` of it first. Then release within 2 days, because npm expires a trusted publisher that hasn't published by then. If it expires before the first release, deploy again to renew it.

### Repository settings

[`infra/github.run.ts`](./infra/github.run.ts) declares the `release` environment (deployments from `trunk` only, the owner as a required reviewer), the `live-tests` environment (`trunk` only, no reviewer, so the weekly run can start by itself), the `trunk` and release-tag rulesets, immutable releases, Dependabot alerts, private vulnerability reporting and secret scanning with push protection. The owner runs it, never CI or an agent:

```sh
cd infra
pnpm run github:plan     # what differs from the live settings
pnpm run github:deploy   # applies it
```

Both need a `GITHUB_TOKEN` with admin access to this repository, and `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` for the state store, from the environment or an untracked `.env`. A later plan shows any setting changed by hand.

## License

Apache-2.0, the same licence as upstream Alchemy. See [LICENSE](./LICENSE).
