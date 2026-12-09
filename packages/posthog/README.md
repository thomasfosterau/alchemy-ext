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

## Credentials

`alchemy profile edit` stores a personal API key, or set `POSTHOG_API_KEY`. `POSTHOG_HOST` selects EU Cloud (`https://eu.posthog.com`) or a self-hosted instance.

## Tests

`pnpm test` with `POSTHOG_TEST_PROJECT_ID` set runs the feature flag suite in that project; add `POSTHOG_TEST_CREATE_PROJECTS=1` to also create and delete a project.

## Notes for upstreaming

- Flags can't be hard-deleted; the provider PATCHes `deleted: true`, which the generated partial-update request doesn't declare.
