# @thomasfosterau/alchemy-planetscale

[PlanetScale](https://planetscale.com) for [Alchemy](https://alchemy.run): everything in [`@alchemy.run/planetscale`](https://www.npmjs.com/package/@alchemy.run/planetscale), re-exported, plus OIDC trusts. Import this package in its place; `providers()` registers both sets of resources.

A trust lets a CI job exchange its OIDC token for a short-lived PlanetScale service token, so no long-lived token is stored.

```sh
npm install alchemy @alchemy.run/planetscale @thomasfosterau/alchemy-planetscale effect
```

```typescript
import * as Planetscale from "@thomasfosterau/alchemy-planetscale";

// providers: Planetscale.providers()
const trust = yield* Planetscale.OidcTrust("Staging", {
  name: "api staging",
  provider: "github_actions",
  maxTtlSeconds: 1800,
  conditions: Planetscale.githubEnvironmentConditions({
    repositoryId: 1234,
    repositoryOwnerId: 5678,
    environment: "staging",
    jobWorkflowRefs: ["acme/api/.github/workflows/deploy.yml@refs/heads/main"],
  }),
  accesses: [
    { access: "read_branch", database: "api" },
    { access: "connect_branch", database: "api" },
  ],
});
// trust.trustId is what the job signs in with; trust.audience what it requests its token for.
```

What this package adds:

| Export | Notes |
| --- | --- |
| `OidcTrust` | Changing its organization or provider replaces it, with a new id; anything else updates it in place. Reordering its conditions or accesses changes nothing. |
| `githubEnvironmentConditions` | The conditions that admit only jobs of one repository's GitHub Environment, by id, so a rename or transfer can't satisfy them. |

- **Accesses.** PlanetScale refuses a trust that names `create_branch_password`, `create_production_branch_password`, `write_service_tokens` or `write_oidc_trusts`. An access without a `database` is on the organization.
- **Conditions match exactly.** `jobWorkflowRefs` can't hold a pattern such as `refs/pull/*`. PlanetScale doesn't document how several values for the same claim combine, so test a trust that lists more than one workflow.
- **Providers.** Only those with a fixed issuer, such as `github_actions`. One that needs an issuer URL, such as `aws`, isn't supported yet.
- **Existing trusts.** One with the same name and provider is only taken over with `adopt(true)`.

## Credentials

One login for every resource, the same as `@alchemy.run/planetscale`'s: `alchemy profile edit --add Planetscale`, or `PLANETSCALE_API_TOKEN_ID`, `PLANETSCALE_API_TOKEN` and `PLANETSCALE_ORGANIZATION`. For `OidcTrust`, a service token needs the `read_oidc_trusts` and `write_oidc_trusts` organization accesses, and can only grant a trust the accesses it has itself. A trust's organization defaults to the login's.

## Moving from `@alchemy.run/planetscale`

Change the import. Resource types and state keys are the same, so nothing is replaced. The `MySQL` and `Postgres` subpaths are mirrored too; import anything else from the package root. `Providers` is `@alchemy.run/planetscale`'s; the collection that holds `OidcTrust` is `ManagementProviders`.

## Moving from a local copy

The resource type, `Planetscale.OidcTrust`, and the provider collection name, `PlanetscaleManagement`, are the keys alchemy's state uses. They won't change, so a stack that declared the same type from its own copy keeps its state.

## Tests

`pnpm test` runs the offline suite against an in-memory stand-in for the API. There is no live suite yet: it would need a throwaway organization.

## Notes for upstreaming

`@distilled.cloud/planetscale` has no operations for trusts, so `Api.ts` defines them with the SDK's protocol, errors and retry policy, from the shapes `planetscale-go` uses. Swap them for the SDK's once it has them.
