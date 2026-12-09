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
