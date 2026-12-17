import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as SentryApi from "@distilled.cloud/sentry";
import * as Sentry from "@thomasfosterau/alchemy-sentry";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { MinimumLogLevel } from "effect/References";

// Live suite: needs a Sentry auth token (SENTRY_AUTH_TOKEN or an
// `alchemy profile`) with org:read, team:admin and project:admin, and the
// organization to deploy into.
const organization = process.env.SENTRY_TEST_ORG;

const { test } = Test.make({ providers: Sentry.providers() });

const logLevel = Effect.provideService(MinimumLogLevel, process.env.DEBUG ? "Debug" : "Info");
const tags = ["provider:sentry", "live"];

const getTeam = (slug: string) =>
  SentryApi.getTeam({ organization_id_or_slug: organization!, team_id_or_slug: slug }).pipe(
    Effect.catchTag("NotFound", () => Effect.undefined),
  );

const getProject = (slug: string) =>
  SentryApi.getProject({ organization_id_or_slug: organization!, project_id_or_slug: slug }).pipe(
    Effect.catchTag("NotFound", () => Effect.undefined),
  );

test.provider.skipIf(!organization)(
  "team, project and client key: create, update, delete",
  (stack) =>
    Effect.gen(function* () {
      const org = organization!;
      yield* stack.destroy();

      const first = yield* stack.deploy(
        Effect.gen(function* () {
          const team = yield* Sentry.Team("Team", { organization: org });
          const project = yield* Sentry.Project("Project", {
            organization: org,
            teams: [team.slug],
            platform: "node",
            defaultRules: false,
          });
          const key = yield* Sentry.ClientKey("Key", {
            organization: org,
            project: project.slug,
          });
          return { team, project, key };
        }),
      );

      expect(first.team.organization).toEqual(org);
      expect(first.project.teams).toEqual([first.team.slug]);
      expect(first.project.platform).toEqual("node");
      expect(first.key.dsn).toContain(first.project.id);
      expect(Redacted.value(first.key.secretDsn)).toContain("@");
      expect((yield* getProject(first.project.slug))?.teams.map((t) => t.slug)).toEqual([
        first.team.slug,
      ]);

      // Update in place: rename the team, change project settings, and
      // rate-limit and rename the key. Ids and the DSN must not change.
      const second = yield* stack.deploy(
        Effect.gen(function* () {
          const team = yield* Sentry.Team("Team", {
            organization: org,
            name: "Alchemy test team",
          });
          const project = yield* Sentry.Project("Project", {
            organization: org,
            teams: [team.slug],
            name: "Alchemy test project",
            platform: "node",
            defaultRules: false,
            resolveAge: 24 * 7,
            scrubIPAddresses: true,
          });
          const key = yield* Sentry.ClientKey("Key", {
            organization: org,
            project: project.slug,
            name: "alchemy-test-key",
            rateLimit: { count: 100, window: 60 },
          });
          return { team, project, key };
        }),
      );

      expect(second.team.id).toEqual(first.team.id);
      expect(second.team.name).toEqual("Alchemy test team");
      expect(second.project.id).toEqual(first.project.id);
      expect(second.project.name).toEqual("Alchemy test project");
      expect(second.key.id).toEqual(first.key.id);
      expect(second.key.dsn).toEqual(first.key.dsn);
      expect(second.key.rateLimit).toEqual({ count: 100, window: 60 });

      const live = yield* getProject(second.project.slug);
      expect(live?.resolveAge).toEqual(24 * 7);
      expect(live?.scrubIPAddresses).toEqual(true);

      yield* stack.destroy();

      // Sentry schedules deletion; the project may linger as
      // pending_deletion, but is gone from the API's point of view.
      const after = yield* getProject(second.project.slug);
      expect(after === undefined || after.status !== "active").toBe(true);
      expect(yield* getTeam(second.team.slug)).toBeUndefined();
    }).pipe(logLevel),
  { tags, timeout: 180_000 },
);

test.provider.skipIf(!organization)(
  "project team access follows the teams prop",
  (stack) =>
    Effect.gen(function* () {
      const org = organization!;
      yield* stack.destroy();

      const deploy = (both: boolean) =>
        stack.deploy(
          Effect.gen(function* () {
            const a = yield* Sentry.Team("TeamA", { organization: org });
            const b = yield* Sentry.Team("TeamB", { organization: org });
            const project = yield* Sentry.Project("Shared", {
              organization: org,
              teams: both ? [a.slug, b.slug] : [a.slug],
              defaultRules: false,
            });
            return { a, b, project };
          }),
        );

      const one = yield* deploy(true);
      expect(one.project.teams).toEqual([one.a.slug, one.b.slug].sort());

      const two = yield* deploy(false);
      expect(two.project.teams).toEqual([two.a.slug]);

      yield* stack.destroy();
    }).pipe(logLevel),
  { tags, timeout: 180_000 },
);

test.provider.skipIf(!organization)(
  "cron monitor, project settings and alerting: create, update, delete",
  (stack) =>
    Effect.gen(function* () {
      const org = organization!;
      yield* stack.destroy();

      // A slug fixed here, because the ownership rules name it in plain text:
      // `team.slug` is an Output, which a template literal would stringify.
      const teamSlug = `alchemy-ops-${Date.now().toString(36)}`;
      const deploy = (v: 1 | 2) =>
        stack.deploy(
          Effect.gen(function* () {
            const team = yield* Sentry.Team("OpsTeam", { organization: org, slug: teamSlug });
            const project = yield* Sentry.Project("OpsProject", {
              organization: org,
              teams: [team.slug],
              platform: "node",
              defaultRules: false,
            });
            const cron = yield* Sentry.CronMonitor("Cron", {
              organization: org,
              project: project.slug,
              schedule: v === 1 ? "0 3 * * *" : [30, "minute"],
              maxRuntime: v === 1 ? 30 : 60,
            });
            const filter = yield* Sentry.InboundFilter("Localhost", {
              organization: org,
              project: project.slug,
              filter: "localhost",
            });
            const ownership = yield* Sentry.ProjectOwnership("Owners", {
              organization: org,
              project: project.slug,
              rules: v === 1 ? `path:src/** #${teamSlug}` : `url:*/api/* #${teamSlug}`,
            });
            const monitor = yield* Sentry.MetricMonitor("Errors", {
              organization: org,
              project: project.slug,
              dataSource: {
                dataset: "events",
                aggregate: "count()",
                query: "is:unresolved",
                time_window: 3600,
                environment: null,
                event_types: ["error"],
              },
              conditionGroup: {
                logicType: "any",
                conditions: [{ type: "gt", comparison: v === 1 ? 100 : 200, conditionResult: 75 }],
              },
            });
            const alert = yield* Sentry.Alert("ErrorsAlert", {
              organization: org,
              monitors: [monitor.id],
              triggers: {
                logicType: "any-short",
                conditions: [{ type: "first_seen_event", comparison: true, conditionResult: true }],
              },
              actionFilters: [
                {
                  logicType: "all",
                  conditions: [],
                  actions: [
                    {
                      type: "email",
                      config: { targetType: "team", targetIdentifier: team.id },
                      data: {},
                    },
                  ],
                },
              ],
              frequency: v === 1 ? 30 : 60,
            });
            const dashboard = yield* Sentry.Dashboard("Dash", {
              organization: org,
              projects: [project.id],
              widgets: [
                {
                  title: v === 1 ? "Errors" : "Errors (renamed)",
                  display_type: "line",
                  widget_type: "error-events",
                  interval: "1h",
                  queries: [
                    {
                      name: "",
                      conditions: "",
                      fields: ["count()"],
                      aggregates: ["count()"],
                      columns: [],
                      orderby: "",
                    },
                  ],
                },
              ],
            });
            return { project, cron, filter, ownership, monitor, alert, dashboard };
          }),
        );

      const one = yield* deploy(1);
      expect(one.cron.scheduleType).toEqual("crontab");
      expect(one.filter.active).toBe(true);
      expect(one.ownership.rules).toContain("path:src/**");
      expect(one.alert.monitors).toEqual([one.monitor.id]);

      const two = yield* deploy(2);
      expect(two.cron.id).toEqual(one.cron.id);
      expect(two.cron.scheduleType).toEqual("interval");
      expect(two.cron.maxRuntime).toEqual(60);
      expect(two.ownership.rules).toContain("url:*/api/*");
      expect(two.monitor.id).toEqual(one.monitor.id);
      expect(two.alert.id).toEqual(one.alert.id);
      expect(two.dashboard.id).toEqual(one.dashboard.id);

      yield* stack.destroy();
    }).pipe(logLevel),
  { tags, timeout: 300_000 },
);

// Inviting sends an email, so this needs an address to invite.
const inviteEmail = process.env.SENTRY_TEST_INVITE_EMAIL;

test.provider.skipIf(!organization || !inviteEmail)(
  "member invite follows teams and role",
  (stack) =>
    Effect.gen(function* () {
      const org = organization!;
      yield* stack.destroy();

      const deploy = (admin: boolean) =>
        stack.deploy(
          Effect.gen(function* () {
            const team = yield* Sentry.Team("MemberTeam", { organization: org });
            const member = yield* Sentry.Member("Invitee", {
              organization: org,
              email: inviteEmail!,
              sendInvite: false,
              teams: [admin ? { team: team.slug, role: "admin" } : team.slug],
            });
            return { team, member };
          }),
        );

      const one = yield* deploy(false);
      expect(one.member.pending).toBe(true);
      expect(one.member.teams).toEqual([one.team.slug]);

      const two = yield* deploy(true);
      expect(two.member.id).toEqual(one.member.id);

      yield* stack.destroy();
    }).pipe(logLevel),
  { tags, timeout: 180_000 },
);
