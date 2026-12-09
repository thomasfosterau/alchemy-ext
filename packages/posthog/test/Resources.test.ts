import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Actions from "@distilled.cloud/posthog/actions";
import * as PostHog from "@thomasfosterau/alchemy-posthog";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { MinimumLogLevel } from "effect/References";

// Live suite for the analytics and pipeline resources: needs a PostHog
// personal API key (POSTHOG_API_KEY or an `alchemy profile`) and
// POSTHOG_TEST_PROJECT_ID, an existing project the tests write to.
const projectId = process.env.POSTHOG_TEST_PROJECT_ID;

const { test } = Test.make({ providers: PostHog.providers() });

const logLevel = Effect.provideService(MinimumLogLevel, process.env.DEBUG ? "Debug" : "Info");
const tags = ["provider:posthog", "live"];

const pageviews = {
  kind: "InsightVizNode",
  source: {
    kind: "TrendsQuery",
    series: [{ kind: "EventsNode", event: "$pageview", math: "total" }],
    interval: "day",
    dateRange: { date_from: "-7d" },
  },
} as unknown as PostHog.InsightQuery;

const resources = (project: string, suffix: string, description: string) =>
  Effect.gen(function* () {
    const action = yield* PostHog.Action("Action", {
      project,
      name: `alchemy-test-action-${suffix}`,
      description,
      steps: [{ event: "$pageview", url: "/pricing" }],
    });
    const cohort = yield* PostHog.Cohort("Cohort", {
      project,
      name: `alchemy-test-cohort-${suffix}`,
      description,
      filters: {
        properties: {
          type: "OR",
          values: [
            {
              type: "AND",
              values: [
                { type: "person", key: "email", operator: "icontains", value: "@example.com" },
              ],
            },
          ],
        },
      } as PostHog.CohortFilters,
    });
    const dashboard = yield* PostHog.Dashboard("Dashboard", {
      project,
      name: `alchemy-test-dashboard-${suffix}`,
    });
    const insight = yield* PostHog.Insight("Insight", {
      project,
      name: `alchemy-test-insight-${suffix}`,
      description,
      query: pageviews,
      dashboards: [dashboard.id],
    });
    const annotation = yield* PostHog.Annotation("Annotation", {
      project,
      content: `alchemy test ${description}`,
      date: "2026-01-01T00:00:00Z",
    });
    const endpoint = yield* PostHog.Endpoint("Endpoint", {
      project,
      name: `alchemy-test-${suffix}`,
      description,
      query: { kind: "HogQLQuery", query: "select count() from events" },
    });
    const key = yield* PostHog.ProjectSecretApiKey("Key", {
      project,
      label: `alchemy-test-${suffix}`,
      scopes: ["endpoint:read"],
    });
    return { action, cohort, dashboard, insight, annotation, endpoint, key };
  });

test.provider.skipIf(!projectId)(
  "analytics resources: create, redeploy, update, delete",
  (stack) =>
    Effect.gen(function* () {
      const project = projectId!;
      const suffix = stack.stage.toLowerCase().replace(/[^a-z0-9-]/g, "-");
      yield* stack.destroy();

      const first = yield* stack.deploy(resources(project, suffix, "first"));
      expect(first.insight.dashboards).toEqual([first.dashboard.id]);
      expect(first.key.value && Redacted.value(first.key.value)).toMatch(/^phs_/);
      expect(first.endpoint.version).toEqual(1);

      const second = yield* stack.deploy(resources(project, suffix, "second"));
      expect(second.action.id).toEqual(first.action.id);
      expect(second.cohort.id).toEqual(first.cohort.id);
      expect(second.insight.id).toEqual(first.insight.id);
      expect(second.annotation.id).toEqual(first.annotation.id);
      expect(second.endpoint.id).toEqual(first.endpoint.id);
      expect(second.key.value && Redacted.value(second.key.value)).toEqual(
        first.key.value && Redacted.value(first.key.value),
      );

      yield* stack.destroy();
      const action = yield* Actions.getAction({ project_id: project, id: first.action.id }).pipe(
        Effect.catchTag("NotFound", () => Effect.undefined),
      );
      expect(action === undefined || action.deleted === true).toBe(true);
    }).pipe(logLevel),
  { tags, timeout: 180_000 },
);
