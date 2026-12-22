# @thomasfosterau/alchemy-github

The [GitHub](https://github.com) repository settings that [`@alchemy.run/github`](https://www.npmjs.com/package/@alchemy.run/github) has no resource for, for [Alchemy](https://alchemy.run): security features and Actions permissions, built on [`@distilled.cloud/github`](https://www.npmjs.com/package/@distilled.cloud/github). Use it beside `@alchemy.run/github`, which covers repositories, rulesets, environments, secrets and the rest.

```sh
npm install alchemy @alchemy.run/github @thomasfosterau/alchemy-github effect
```

```typescript
import * as GitHub from "@alchemy.run/github";
import * as GitHubSettings from "@thomasfosterau/alchemy-github";

// providers: Layer.mergeAll(GitHub.providers(), GitHubSettings.providers())
yield* GitHubSettings.SecuritySettings("Security", {
  owner: "acme",
  repository: "api",
  vulnerabilityAlerts: true,
  secretScanning: true,
  secretScanningPushProtection: true,
  privateVulnerabilityReporting: true,
  immutableReleases: true,
});
```

| Resource | Notes |
| --- | --- |
| `GitHubSettings.SecuritySettings` | Dependabot alerts and security updates, secret scanning and push protection, private vulnerability reporting, immutable releases. A toggle left out is not managed. |
| `GitHubSettings.ActionsPermissions` | Whether Actions run, which actions are allowed, SHA pinning, and the default `GITHUB_TOKEN` permissions. |

Both are settings rather than objects: declaring one takes over whatever is set, a deploy writes only what differs, and destroying it leaves the repository as it is.

## Credentials

The same login as `GitHub.providers()`: `alchemy profile edit`, or `GITHUB_ACCESS_TOKEN` / `GITHUB_TOKEN`. The token needs admin access to the repository.

## Tests

`pnpm test` runs the offline suite against an in-memory stand-in for the API. There is no live suite yet: it would need a throwaway repository and an admin token for it.
