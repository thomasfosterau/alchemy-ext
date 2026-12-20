# @thomasfosterau/alchemy-sentry

[Sentry](https://sentry.io) for [Alchemy](https://alchemy.run): teams, members, projects, client keys (DSNs), cron and metric monitors, alerts, dashboards and project settings, built on [`@distilled.cloud/sentry`](https://www.npmjs.com/package/@distilled.cloud/sentry).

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
| `Sentry.Member` | Invites by email; `orgRole` and `teams` sync in place. Destroying removes the member. |
| `Sentry.TeamMembership` | Puts an existing member on a team, with an optional team role. |
| `Sentry.Project` | Team access follows `teams`; settings left `undefined` are not managed. |
| `Sentry.ClientKey` | Exposes the public DSN, the secret DSN (redacted) and the OTLP endpoints. |
| `Sentry.InboundFilter` | Turns one inbound data filter on (and off again on destroy). |
| `Sentry.ProjectOwnership` | Ownership rules for a project; destroying clears them. |
| `Sentry.ServiceHook` | Project webhook; exposes the signing secret (redacted). Needs the `servicehooks` feature. |
| `Sentry.CronMonitor` | Crontab or interval schedule; the slug is what SDKs check in with. |
| `Sentry.MetricMonitor` | Threshold, change or anomaly monitor over errors, spans, logs, metrics or sessions (replaces metric alert rules). |
| `Sentry.Alert` | Triggers, filters and actions for issues from its `monitors` (replaces issue alert rules). |
| `Sentry.Dashboard` | Custom dashboard; the widget list is replaced on update. |

```typescript
const errors = yield* Sentry.MetricMonitor("ErrorSpike", {
  organization: "acme",
  project: project.slug,
  dataSource: {
    dataset: "events",
    aggregate: "count()",
    query: "is:unresolved",
    time_window: 3600,
    environment: "production",
    event_types: ["error"],
  },
  conditionGroup: { logicType: "any", conditions: [{ type: "gt", comparison: 100, conditionResult: 75 }] },
});
yield* Sentry.Alert("ErrorSpikeAlert", {
  organization: "acme",
  monitors: [errors.id],
  triggers: {
    logicType: "any-short",
    conditions: [{ type: "first_seen_event", comparison: true, conditionResult: true }],
  },
  actionFilters: [
    {
      logicType: "all",
      conditions: [],
      actions: [{ type: "email", config: { targetType: "team", targetIdentifier: team.id }, data: {} }],
    },
  ],
});
```

## Credentials

`alchemy profile edit` stores an auth token, or set `SENTRY_AUTH_TOKEN` (an internal integration token or user token with `org:read`, `org:write`, `team:admin`, `project:admin`, `member:admin` and `alerts:write`; drop the scopes for resources you don't use). `SENTRY_URL` selects a regional host or a self-hosted instance.

## Tests

`pnpm test` always runs the offline suite against an in-memory stand-in, even when live credentials are exported. With `SENTRY_TEST_ORG` set it also deploys into that organization. The member test also needs `SENTRY_TEST_INVITE_EMAIL` (it invites that address without sending the email); the automated live runner requires it and fails rather than skipping the test.

## Notes for upstreaming

- The generated operations take paths relative to `/api/0`, while the SDK's default base URL is the bare origin; `Credentials.ts` appends `/api/0`. This belongs in distilled's Sentry credentials.
- `updateProject`'s generated request marks `digestsMinDelay`, `digestsMaxDelay`, `securityToken` and `securityTokenHeader` required. The endpoint is a partial update, so the provider sends only changed fields through a cast; a distilled patch should make them optional.
- The Dashboard update request marks `layout.min_h` required while the create request has no such field; the provider casts the update request.
- The generated spec has no legacy issue alert rule or metric alert rule endpoints (`/projects/{org}/{project}/rules/`, `/organizations/{org}/alert-rules/`), so this package manages alerting through the newer Monitors (detectors) and Alerts (workflows) APIs only.
- Org auth tokens can't be managed with a token (Sentry only lets a signed-in session or an OAuth app with `org:tokens` create or revoke them), so there is no `AuthToken` resource.

## Not covered yet

Spike protection, notification actions, data forwarding, symbol sources, code mappings, CODEOWNERS files, external teams and users, releases and deploys, and organization settings. Most need an installed integration or are deploy-time data rather than infrastructure.
