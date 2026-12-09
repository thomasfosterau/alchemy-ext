import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Flags from "@distilled.cloud/posthog/feature_flags";
import * as Org from "@distilled.cloud/posthog/organizations";
import * as PostHog from "@thomasfosterau/alchemy-posthog";
import * as Effect from "effect/Effect";
import { MinimumLogLevel } from "effect/References";

// Live suite: needs a PostHog personal API key (POSTHOG_API_KEY or an
// `alchemy profile`).
//
// - POSTHOG_TEST_PROJECT_ID: an existing project the flag tests write to.
// - POSTHOG_TEST_CREATE_PROJECTS=1: also create and delete a project, which
//   needs a plan that allows more than one project.
const projectId = process.env.POSTHOG_TEST_PROJECT_ID;
const createProjects = process.env.POSTHOG_TEST_CREATE_PROJECTS === "1";

const { test } = Test.make({ providers: PostHog.providers() });

const logLevel = Effect.provideService(MinimumLogLevel, process.env.DEBUG ? "Debug" : "Info");
const tags = ["provider:posthog", "live"];

const getFlag = (project: string, id: number) =>
  Flags.getFeatureFlag({ project_id: project, id }).pipe(
    // Deleted flags are soft-deleted: still readable, marked `deleted`.
    Effect.map((flag) => (flag.deleted ? undefined : flag)),
    Effect.catchTag("NotFound", () => Effect.undefined),
  );

test.provider.skipIf(!projectId)(
  "feature flag: create, roll out, go multivariate, delete",
  (stack) =>
    Effect.gen(function* () {
      const project = projectId!;
      // Deterministic per user so reruns reconcile the same flag.
      const key = `alchemy-test-${stack.stage}`.toLowerCase().replace(/[^a-z0-9-]/g, "-");
      yield* stack.destroy();

      const first = yield* stack.deploy(
        PostHog.FeatureFlag("Flag", { project, key, description: "alchemy test flag" }),
      );
      expect(first.key).toEqual(key);
      expect(first.active).toBe(true);

      // A redeploy with the same props must not touch the flag.
      const same = yield* stack.deploy(
        PostHog.FeatureFlag("Flag", { project, key, description: "alchemy test flag" }),
      );
      expect((yield* getFlag(project, same.id))?.version).toEqual(
        (yield* getFlag(project, first.id))?.version,
      );

      const rolled = yield* stack.deploy(
        PostHog.FeatureFlag("Flag", {
          project,
          key,
          description: "alchemy test flag",
          conditions: [{ rolloutPercentage: 25 }],
        }),
      );
      expect(rolled.id).toEqual(first.id);
      const groups = (yield* getFlag(project, rolled.id))?.filters?.groups as
        | { rollout_percentage: number }[]
        | undefined;
      expect(groups?.[0]?.rollout_percentage).toEqual(25);

      const multivariate = yield* stack.deploy(
        PostHog.FeatureFlag("Flag", {
          project,
          key,
          variants: [
            { key: "control", rolloutPercentage: 50 },
            { key: "test", rolloutPercentage: 50 },
          ],
          payloads: { test: { colour: "green" } },
        }),
      );
      expect(multivariate.id).toEqual(first.id);
      expect(
        (multivariate.filters.multivariate as { variants: { key: string }[] }).variants.map(
          (v) => v.key,
        ),
      ).toEqual(["control", "test"]);

      yield* stack.destroy();
      expect(yield* getFlag(project, first.id)).toBeUndefined();

      // The key is held by the soft-deleted flag: a new deploy restores it.
      const restored = yield* stack.deploy(PostHog.FeatureFlag("Flag", { project, key }));
      expect(restored.key).toEqual(key);
      yield* stack.destroy();
    }).pipe(logLevel),
  { tags, timeout: 120_000 },
);

test.provider.skipIf(!createProjects)(
  "project: create, update settings, delete",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const created = yield* stack.deploy(PostHog.Project("Project", { timezone: "UTC" }));
      expect(created.apiToken).toMatch(/^phc_/);
      expect(created.timezone).toEqual("UTC");

      const updated = yield* stack.deploy(
        PostHog.Project("Project", {
          timezone: "Europe/London",
          anonymizeIps: true,
          tags: ["alchemy-test"],
        }),
      );
      expect(updated.id).toEqual(created.id);
      expect(updated.apiToken).toEqual(created.apiToken);
      expect(updated.timezone).toEqual("Europe/London");

      yield* stack.destroy();
      const after = yield* Org.getOrganizationsProject({
        organization_id: created.organization,
        id: created.id,
      }).pipe(Effect.catchTag("NotFound", () => Effect.undefined));
      expect(after === undefined || after.is_pending_deletion === true).toBe(true);
    }).pipe(logLevel),
  { tags, timeout: 120_000 },
);
