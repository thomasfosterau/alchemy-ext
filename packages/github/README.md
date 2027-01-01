# @thomasfosterau/alchemy-github

[GitHub](https://github.com) for [Alchemy](https://alchemy.run): everything in [`@alchemy.run/github`](https://www.npmjs.com/package/@alchemy.run/github), re-exported, plus the repository settings it has no resource for, security features and Actions permissions. Import this package in its place; `providers()` registers both sets of resources and takes the same options.

```sh
npm install alchemy @alchemy.run/github @thomasfosterau/alchemy-github effect
```

```typescript
import * as GitHub from "@thomasfosterau/alchemy-github";

// providers: GitHub.providers()
yield* GitHub.Repository("Repository", { owner: "acme", name: "api" });
yield* GitHub.SecuritySettings("Security", {
  owner: "acme",
  repository: "api",
  vulnerabilityAlerts: true,
  secretScanning: true,
  secretScanningPushProtection: true,
  privateVulnerabilityReporting: true,
  immutableReleases: true,
});
```

What this package adds:

| Resource | Notes |
| --- | --- |
| `GitHub.SecuritySettings` | Dependabot alerts and security updates, secret scanning and push protection, private vulnerability reporting, immutable releases. A toggle left out is not managed. |
| `GitHub.ActionsPermissions` | Whether Actions run, which actions are allowed, SHA pinning, and the default `GITHUB_TOKEN` permissions. |

Both are settings rather than objects: declaring one takes over whatever is set, a deploy writes only what differs, and destroying it leaves the repository as it is.

## Credentials

One login for every resource, the same as `@alchemy.run/github`'s: `alchemy profile edit`, or `GITHUB_ACCESS_TOKEN` / `GITHUB_TOKEN`. `SecuritySettings` and `ActionsPermissions` need a token with admin access to the repository.

## Moving from `@alchemy.run/github`

Change the import. Resource types and state keys are the same, so nothing is replaced. Import from the package root: of `@alchemy.run/github`'s subpaths, only its root exports are mirrored. `Providers` is `@alchemy.run/github`'s; the collection of the two resources above is `SettingsProviders`.

## Tests

`pnpm test` runs the offline suite against an in-memory stand-in for the API. There is no live suite yet: it would need a throwaway repository and an admin token for it.
