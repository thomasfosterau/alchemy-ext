# @thomasfosterau/alchemy-posthog

[PostHog](https://posthog.com) for [Alchemy](https://alchemy.run): projects, feature flags, analytics, experiments and data pipelines, built on [`@distilled.cloud/posthog`](https://www.npmjs.com/package/@distilled.cloud/posthog).

```sh
npm install alchemy @thomasfosterau/alchemy-posthog effect
```

```typescript
const project = yield* PostHog.Project("App", { timezone: "Europe/London" });
yield* PostHog.FeatureFlag("NewCheckout", {
  project: project.id,
  key: "new-checkout",
  conditions: [{ rolloutPercentage: 20 }],
});
// project.apiToken and project.apiHost configure posthog-js

const dashboard = yield* PostHog.Dashboard("Overview", { project: project.id });
yield* PostHog.Insight("PageViews", {
  project: project.id,
  dashboards: [dashboard.id],
  query: {
    kind: "InsightVizNode",
    source: { kind: "TrendsQuery", series: [{ kind: "EventsNode", event: "$pageview" }] },
  },
});
```

| Resource | Notes |
| --- | --- |
| **Project** | |
| `PostHog.Project` | Defaults to the API key's current organization. Creating projects needs a plan with more than one project. |
| `PostHog.ProjectSecretApiKey` | A project-scoped key for servers (endpoints, local flag evaluation). Its `value` is only known when the stack creates it. |
| `PostHog.ProjectTokens` | Reads a project's public and secret API keys, and resets or rotates them when `projectTokenVersion` or `secretTokenVersion` goes up. Works on a `Project.lookup` too; it never creates or deletes a project. |
| `PostHog.ReverseProxy` | Managed reverse proxy on your own subdomain. Point a CNAME at `targetCname`. |
| **Feature flags and experiments** | |
| `PostHog.FeatureFlag` | `conditions`, `variants` and `payloads` build the targeting; `filters` passes PostHog's raw shape. Deleting soft-deletes, as the UI does, and a later deploy with the same key restores the flag. |
| `PostHog.Experiment` | Created as a draft; launch, pause and end it in the UI. Uses an existing flag with its key, or has PostHog create one. Adopted by flag key. |
| `PostHog.EarlyAccessFeature` | A feature users opt into, backed by a flag. |
| `PostHog.Survey` | Created as a draft and kept in sync; launch and stop it in the UI. Questions, conditions and appearance compare as subsets, because PostHog fills in defaults. Deleting deletes its responses too. |
| **Product analytics** | |
| `PostHog.Action` | Named group of events. Names are unique, so an action is adopted by name. |
| `PostHog.Cohort` | Dynamic cohort from property and behavioral filters. |
| `PostHog.Insight` | Any insight query (trends, funnels, SQL). `dashboards` places it as a tile on dashboards. |
| `PostHog.Dashboard` | The dashboard itself; add tiles with `PostHog.Insight`'s `dashboards`. |
| `PostHog.Annotation` | Chart marker for a release or incident. Tracked by id only. |
| **Data** | |
| `PostHog.Endpoint` | A query served over HTTP. A query change publishes a new version; a name change replaces it, since callers use the URL. |
| `PostHog.WarehouseView` | Saved HogQL view, optionally refreshed on a schedule. A name change replaces it. |
| `PostHog.HogFunction` | CDP destination, transformation, site app or webhook source, from a template or your own Hog. |
| `PostHog.BatchExport` | Scheduled export to S3, BigQuery, Snowflake, Postgres, Redshift, Databricks or Azure. |

Resources whose names PostHog doesn't keep unique (cohorts, insights, dashboards, functions, exports, early access features) are adopted by name only when exactly one matches. Actions, cohorts, insights, dashboards, annotations, experiments and functions are soft-deleted, as the UI does; the rest are deleted. PostHog never returns secret function inputs or destination credentials, so the provider re-sends them only when their values in props change.

### Secrets in props

Alchemy keeps a resource's props in state, and encrypts only `Redacted` values there (with `StateEncryption`). Pass secret `HogFunction` inputs as `Redacted`, and a `BatchExport`'s inline credentials as `Redacted` values in `credentials` rather than in `destination.config`; better still, use a PostHog integration (`integration_id`). The providers reveal them only to build a request. To tell whether a hidden value changed, each resource records an HMAC-SHA256 of every value it sent (`inputDigests`, `destinationDigests`), keyed by the PostHog API key, so state never needs the value itself. A deploy with a different API key, or the first deploy of state written before 0.3.0, re-sends the hidden values once.

To keep any of these when its resource is removed from the stack, pipe it through `RemovalPolicy.retain()`.

## Credentials

`alchemy profile edit` stores a personal API key, or set `POSTHOG_API_KEY`. `POSTHOG_HOST` selects EU Cloud (`https://eu.posthog.com`) or a self-hosted instance.

## Tests

`pnpm test` always runs the offline suite against an in-memory stand-in for the API, covering request paths, no-op redeploys, soft deletes and hidden secrets, even when live credentials are exported. With `POSTHOG_TEST_PROJECT_ID` set it also runs the live suites in that project; add `POSTHOG_TEST_CREATE_PROJECTS=1` to also create and delete a project. The automated live runner requires both settings and fails rather than skipping either group.

## Notes for upstreaming

- Flags can't be hard-deleted; the provider PATCHes `deleted: true`, which the generated partial-update request doesn't declare. Dashboards are the same.
- No PostHog list operation declares a pagination trait, so `.items()`/`.pages()` aren't available; the providers page with `limit`/`offset` themselves (warehouse views page by number).
- Insight get and update take `id: string`, while `InsightOutput.id` is a number.
- The early access feature partial update doesn't declare `payload`, which the API applies.
- `ProjectSecretAPIKey.value` isn't marked sensitive (its `ai_credential` is), so the SDK returns it as a plain string.
- Warehouse view renames need a two-step plan token (`rename_plan` then `rename`); the provider replaces the view instead.
- The SDK has no `rotate_secret_token` operation and no `secret_api_token` on projects. PostHog documents both only on its deprecated `/environments/` endpoints, which the SDK dropped in rc.15, so `ProjectTokens` defines those two calls itself in `internal.ts` with the SDK's protocol and errors. Its project key reset uses the SDK's `organizationsProjectsResetTokenPartialUpdate`.
