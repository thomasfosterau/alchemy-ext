# @thomasfosterau/alchemy-sentry

[Sentry](https://sentry.io) for [Alchemy](https://alchemy.run): teams, projects and client keys (DSNs), built on [`@distilled.cloud/sentry`](https://www.npmjs.com/package/@distilled.cloud/sentry).

```sh
npm install alchemy @thomasfosterau/alchemy-sentry effect
```

```typescript
const team = yield* Sentry.Team("Backend", { organization: "acme" });
const project = yield* Sentry.Project("Api", {
  organization: "acme",
  teams: [team.slug],
  platform: "node",
});
const key = yield* Sentry.ClientKey("ApiKey", { organization: "acme", project: project.slug });
// key.dsn → SENTRY_DSN
```

| Resource | Notes |
| --- | --- |
| `Sentry.Team` | Slug and name update in place. |
| `Sentry.Project` | Team access follows `teams`; settings left `undefined` are not managed. |
| `Sentry.ClientKey` | Exposes the public DSN, the secret DSN (redacted) and the OTLP endpoints. |

## Credentials

`alchemy profile edit` stores an auth token, or set `SENTRY_AUTH_TOKEN` (an organization token or internal integration token with `org:read`, `team:admin` and `project:admin`). `SENTRY_URL` selects a regional host or a self-hosted instance.

## Tests

`pnpm test` with `SENTRY_TEST_ORG` set deploys into that organization.

## Notes for upstreaming

- The generated operations take paths relative to `/api/0`, while the SDK's default base URL is the bare origin; `Credentials.ts` appends `/api/0`. This belongs in distilled's Sentry credentials.
- `updateProject`'s generated request marks `digestsMinDelay`, `digestsMaxDelay`, `securityToken` and `securityTokenHeader` required. The endpoint is a partial update, so the provider sends only changed fields through a cast; a distilled patch should make them optional.
