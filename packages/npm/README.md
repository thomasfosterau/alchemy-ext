# @thomasfosterau/alchemy-npm

[npm](https://www.npmjs.com) for [Alchemy](https://alchemy.run): organizations, teams, package access and publishing settings, dist-tags, owners, deprecations and access tokens, built on [`@distilled.cloud/npm`](https://www.npmjs.com/package/@distilled.cloud/npm).

```sh
npm install alchemy @thomasfosterau/alchemy-npm effect
```

```typescript
yield* NPM.TrustedPublisher("Sdk", {
  package: "@acme/sdk",
  publisher: { type: "github", repository: "acme/sdk", workflow: "release.yml" },
});
yield* NPM.PackageAccess("SdkAccess", {
  package: "@acme/sdk",
  requireTwoFactor: true,
  allowTokensToBypass: false,
});
const team = yield* NPM.Team("Developers", { org: "acme", name: "developers" });
yield* NPM.OrgMember("Alice", { org: "acme", user: "alice" });
yield* NPM.TeamMember("AliceDevelopers", { org: "acme", team: team.name, user: "alice" });
yield* NPM.TeamPackageAccess("SdkDevelopers", {
  org: "acme",
  team: team.name,
  package: "@acme/sdk",
});
yield* NPM.DistTag("SdkNext", { package: "@acme/sdk", tag: "next", version: "2.0.0-rc.1" });
yield* NPM.PackageDeprecation("SdkV1", {
  package: "@acme/sdk",
  versions: "<2",
  message: "Upgrade to 2.x",
});
```

| Resource | Notes |
| --- | --- |
| `NPM.TrustedPublisher` | GitHub Actions, GitLab CI/CD or CircleCI. Creates a package that does not exist yet with an empty `0.0.0` (`initialRelease: false` turns that off). npm expires a new trusted publisher that has not published within 2 days; redeploying renews it while the package has only its placeholder. Not read back during refresh, because every read needs a one-time password. |
| `NPM.PackageAccess` | Visibility and publishing 2FA settings. Removing it leaves the settings as they are. |
| `NPM.TeamPackageAccess` | Grants an organization team `read-only` or `read-write` access. |
| `NPM.Team` | A team in an organization. npm can't edit or read back a team's description, so it is only set at creation. |
| `NPM.TeamMember` | Puts an organization member on a team. |
| `NPM.OrgMember` | Organization membership and role (`developer`, `admin`, `owner`). New users get an emailed invitation and show as `invited` until they accept; redeploying doesn't re-send it. |
| `NPM.DistTag` | Points a dist-tag at a published version. Removing it removes the tag, except `latest`. |
| `NPM.PackageOwner` | Adds a maintainer to a package, like `npm owner add`. Won't remove the last maintainer. |
| `NPM.PackageDeprecation` | Deprecates the versions in a semver range, including ones published later. Removing it lifts its message. |
| `NPM.AccessToken` | A granular access token (value is `Redacted`). Any change creates a new token and revokes the old one; an expired or revoked token is recreated on the next deploy. |

## Credentials and one-time passwords

`alchemy profile edit` stores an npm token, or set `NPM_TOKEN`. npm requires two-factor authentication for these writes and refuses tokens that bypass it, so a deploy that changes them asks for a one-time password in the terminal, reads `NPM_OTP`, or derives a current code from `NPM_OTP_SECRET` (a base32 TOTP seed). Protect that seed like a password; it enables unattended deploys. Provide `Otp.fromCode(code)` as a layer to supply codes another way.

Creating an `AccessToken` also needs the account password: it's read from `NPM_PASSWORD` or asked for in the terminal, and never stored. Provide `Password.fromPassword(password)` to supply it another way.

## Tests

Locally, each live test runs when its variables are set; see the top of `test/NPM.test.ts`. The offline suites always run beside them:

- `NPM_TEST_PACKAGE`: a package you maintain (trusted publisher, dist-tag, deprecation).
- `NPM_TEST_ORG`, with `NPM_TEST_TEAM` (team access), `NPM_TEST_USER` (an org member, for team membership and package owner) and `NPM_TEST_INVITEE` (someone outside the org).
- `NPM_TEST_TOKENS=1` and `NPM_PASSWORD` for access tokens.

The automated live runner also requires `NPM_TOKEN` and `NPM_OTP_SECRET`, requires every variable above, and fails on any skip. The scheduled workflow stores them in the protected `live-tests` environment for a dedicated sandbox account.

## Notes for upstreaming

- The generated `team` operations address memberships and team deletion at `/-/org/{org}/{team}`, but the registry (and npm's own `libnpmteam`) uses `/-/team/{org}/{team}`. `src/Registry.ts` defines the correct operations with distilled's own protocol, errors and retry policy, so each can be swapped for the generated one once fixed.
- The distilled spec has no dist-tag, user profile or packument (owners, deprecation) operations; `src/Registry.ts` adds them following `npm dist-tag`, `npm owner` and `npm deprecate`.
- `access.deleteTeamPackageGrant` doesn't declare the `package` body member the registry reads; the provider passes it through a cast.
- Team and access writes need the `npm-otp` header but their generated requests have no `npmOtp` member, so `Otp.withOtp` adds the header on retry. Declaring the member in distilled would remove that.
