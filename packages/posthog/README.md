# @thomasfosterau/alchemy-posthog

[PostHog](https://posthog.com) for [Alchemy](https://alchemy.run): projects and feature flags, built on [`@distilled.cloud/posthog`](https://www.npmjs.com/package/@distilled.cloud/posthog).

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
```

| Resource | Notes |
| --- | --- |
| `PostHog.Project` | Defaults to the API key's current organization. Creating projects needs a plan with more than one project. |
| `PostHog.FeatureFlag` | `conditions`, `variants` and `payloads` build the targeting; `filters` passes PostHog's raw shape. Deleting soft-deletes, as the UI does, and a later deploy with the same key restores the flag. |
| `PostHog.Dashboard` | The dashboard itself, not its tiles. Deleting soft-deletes, as the UI does. Adopted by name only when one dashboard has it. |
| `PostHog.Survey` | Created as a draft and kept in sync; launch and stop it in the UI. Questions, conditions and appearance compare as subsets, because PostHog fills in defaults. Deleting deletes its responses too. |

To keep a dashboard or survey when its resource is removed from the stack, pipe it through `RemovalPolicy.retain()`.

## Credentials

`alchemy profile edit` stores a personal API key, or set `POSTHOG_API_KEY`. `POSTHOG_HOST` selects EU Cloud (`https://eu.posthog.com`) or a self-hosted instance.

## Tests

`pnpm test` with `POSTHOG_TEST_PROJECT_ID` set runs the feature flag, dashboard and survey suites in that project; add `POSTHOG_TEST_CREATE_PROJECTS=1` to also create and delete a project.

## Notes for upstreaming

- Flags can't be hard-deleted; the provider PATCHes `deleted: true`, which the generated partial-update request doesn't declare. Dashboards are the same.
- The SDK has no `rotate_secret_token` operation and no `secret_api_token` on projects, so there is no resource for rotating a project's tokens yet.
