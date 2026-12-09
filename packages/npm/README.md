# @thomasfosterau/alchemy-npm

[npm](https://www.npmjs.com) for [Alchemy](https://alchemy.run): trusted publishing, package access settings and team access, built on [`@distilled.cloud/npm`](https://www.npmjs.com/package/@distilled.cloud/npm).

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
yield* NPM.TeamPackageAccess("SdkDevelopers", {
  org: "acme",
  team: "developers",
  package: "@acme/sdk",
});
```

| Resource | Notes |
| --- | --- |
| `NPM.TrustedPublisher` | GitHub Actions, GitLab CI/CD or CircleCI. Not read back during refresh, because every read needs a one-time password. |
| `NPM.PackageAccess` | Visibility and publishing 2FA settings. Removing it leaves the settings as they are. |
| `NPM.TeamPackageAccess` | Grants an organization team `read-only` or `read-write` access. |

## Credentials and one-time passwords

`alchemy profile edit` stores an npm token, or set `NPM_TOKEN`. npm requires two-factor authentication for these writes and refuses tokens that bypass it, so a deploy that changes them asks for a one-time password in the terminal, or reads `NPM_OTP`. Provide `Otp.fromCode(code)` as a layer to supply codes another way.

## Tests

The live suite needs a person for the one-time password. Set `NPM_TEST_PACKAGE` (and `NPM_TEST_ORG` and `NPM_TEST_TEAM` for team access) and run `pnpm test`.

## Notes for upstreaming

- The generated `team` operations address memberships and team deletion at `/-/org/{org}/{team}`, but the registry (and npm's own `libnpmteam`) uses `/-/team/{org}/{team}`. A `Team` resource waits on that distilled fix.
- `access.deleteTeamPackageGrant` doesn't declare the `package` body member the registry reads; the provider passes it through a cast.
- Team and access writes need the `npm-otp` header but their generated requests have no `npmOtp` member, so `Otp.withOtp` adds the header on retry. Declaring the member in distilled would remove that.
