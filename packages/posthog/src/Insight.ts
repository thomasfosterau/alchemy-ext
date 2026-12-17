import * as Insights from "@distilled.cloud/posthog/insights";
import { unownedUnlessPrevious } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import { dropsNestedValue, findOnly, isSubset, nameOrPhysical, sameTags } from "./internal.ts";
import type { Providers } from "./Providers.ts";

/**
 * What the insight shows: an `InsightVizNode` (trends, funnels, retention,
 * paths, ...), a `DataTableNode` or a `DataVisualizationNode` (SQL).
 */
export type InsightQuery = Insights.InsightQuerySchema;

export interface InsightProps {
  /**
   * ID of the project the insight belongs to, e.g. `project.id`. Changing
   * it triggers a replacement.
   */
  project: number | string;
  /**
   * Insight name. PostHog allows several insights with one name; the
   * provider only adopts an existing insight whose name is unambiguous.
   *
   * @default ${stack}-${id}-${stage}-${suffix}
   */
  name?: string;
  /** Description, shown under the name. */
  description?: string;
  /** The query the insight runs. */
  query: InsightQuery;
  /**
   * IDs of the dashboards the insight is a tile on, e.g. `[dashboard.id]`.
   * Left `undefined`, tiles added in the UI are kept.
   */
  dashboards?: number[];
  /** Tags on the insight. */
  tags?: string[];
  /** Star the insight. */
  favorited?: boolean;
}

export interface InsightAttributes {
  /** Insight ID, used by alerts and subscriptions. */
  id: number;
  /** Short ID in the insight's URL, `/insights/{shortId}`. */
  shortId: string;
  /** ID of the project the insight belongs to. */
  project: string;
  /** Insight name. */
  name: string;
  /** IDs of the dashboards the insight is a tile on. */
  dashboards: number[];
}

export type Insight = Resource<
  "PostHog.Insight",
  InsightProps,
  InsightAttributes,
  never,
  Providers,
  InsightLookup
>;

/** Props for {@link Insight.lookup}: find an insight by id, short id or name. */
export type InsightLookup =
  | { project: number | string; id: number }
  | { project: number | string; shortId: string }
  | { project: number | string; name: string };

/** PostHog returned an insight without its id. */
export class InsightUnexpectedResponse extends Data.TaggedError("InsightUnexpectedResponse")<{
  readonly message: string;
}> {}

/**
 * A saved PostHog insight: a trend, funnel, retention, paths or SQL query,
 * optionally placed as a tile on dashboards.
 *
 * Deleting the resource soft-deletes the insight, as the PostHog UI does.
 * @see https://posthog.com/docs/product-analytics/insights
 *
 * ### Creating an Insight
 * **Example:** Daily page views on a dashboard
 * ```typescript
 * const dashboard = yield* PostHog.Dashboard("Overview", { project: project.id });
 * yield* PostHog.Insight("PageViews", {
 *   project: project.id,
 *   name: "Page views",
 *   dashboards: [dashboard.id],
 *   query: {
 *     kind: "InsightVizNode",
 *     source: {
 *       kind: "TrendsQuery",
 *       series: [{ kind: "EventsNode", event: "$pageview", math: "total" }],
 *       interval: "day",
 *       dateRange: { date_from: "-30d" },
 *     },
 *   },
 * });
 * ```
 *
 * **Example:** A SQL insight
 * ```typescript
 * yield* PostHog.Insight("TopPages", {
 *   project: project.id,
 *   name: "Top pages",
 *   query: {
 *     kind: "DataVisualizationNode",
 *     source: {
 *       kind: "HogQLQuery",
 *       query: "select properties.$pathname, count() from events group by 1 order by 2 desc limit 10",
 *     },
 *   },
 * });
 * ```
 *
 * @resource
 * @product Product Analytics
 */
export const Insight = Resource<Insight>("PostHog.Insight");

const sameIds = (desired: readonly number[] | undefined, observed: readonly number[] | undefined) =>
  desired === undefined ||
  [...new Set(desired)].sort((a, b) => a - b).join(",") ===
    [...new Set(observed ?? [])].sort((a, b) => a - b).join(",");

const toAttrs = Effect.fn(function* (project: string, insight: Insights.InsightOutput) {
  if (insight.id === undefined || insight.short_id === undefined) {
    return yield* new InsightUnexpectedResponse({
      message: `PostHog returned an insight without an id or short_id in project ${project}`,
    });
  }
  return {
    id: insight.id,
    shortId: insight.short_id,
    project,
    name: insight.name ?? "",
    dashboards: [...(insight.dashboards ?? [])],
  } satisfies InsightAttributes;
});

export const InsightProvider = () =>
  Provider.effect(
    Insight,
    Effect.gen(function* () {
      const create = yield* Insights.createInsight;
      const get = yield* Insights.getInsight;
      const list = yield* Insights.listInsights;
      const patch = yield* Insights.updateInsightsPartial;

      // `refresh: "force_cache"` never computes results, which can be slow.
      const getById = (project: string, id: number) =>
        get({ project_id: project, id: String(id), refresh: "force_cache" }).pipe(
          Effect.map((insight) => (insight.deleted ? undefined : insight)),
          Effect.catchTag("NotFound", () => Effect.undefined),
        );

      const findOne = (
        project: string,
        filter: Partial<Insights.ListInsightsRequest>,
        predicate: (insight: Insights.InsightOutput) => boolean,
      ) =>
        findOnly(
          (paging) => list({ project_id: project, saved: true, basic: true, ...filter, ...paging }),
          (insight) => !insight.deleted && predicate(insight),
        ).pipe(
          Effect.flatMap((match) =>
            match?.id === undefined ? Effect.undefined : getById(project, match.id),
          ),
        );

      // Names are not unique: only an unambiguous match is adopted.
      const findByName = (project: string, name: string) =>
        findOne(project, { search: name }, (insight) => insight.name === name);

      const desiredBody = (name: string, props: InsightProps) => ({
        name,
        description: props.description ?? "",
        query: props.query,
        ...(props.dashboards !== undefined ? { dashboards: props.dashboards } : {}),
        ...(props.tags !== undefined ? { tags: props.tags } : {}),
        ...(props.favorited !== undefined ? { favorited: props.favorited } : {}),
      });

      const inSync = (body: ReturnType<typeof desiredBody>, insight: Insights.InsightOutput) =>
        insight.name === body.name &&
        (insight.description ?? "") === body.description &&
        isSubset(body.query, insight.query) &&
        sameIds(body.dashboards, insight.dashboards) &&
        sameTags(body.tags, insight.tags) &&
        (body.favorited === undefined || Boolean(insight.favorited) === body.favorited);

      return {
        stables: ["id", "shortId", "project"],
        diff: Effect.fn(function* ({ news, output }) {
          if (!isResolved(news)) return undefined;
          if (output && String(news.project) !== output.project) {
            return { action: "replace" } as const;
          }
          return undefined;
        }),
        read: Effect.fn(function* ({ id, instanceId, olds, output, previous }) {
          if (output) {
            const insight = yield* getById(output.project, output.id);
            return insight ? yield* toAttrs(output.project, insight) : undefined;
          }
          if (!olds) return undefined;
          const project = String(olds.project);
          const match = yield* findByName(
            project,
            yield* nameOrPhysical(olds.name, id, instanceId),
          );
          if (!match) return undefined;
          return unownedUnlessPrevious(yield* toAttrs(project, match), previous, "id");
        }),
        reconcile: Effect.fn(function* ({ id, instanceId, news, olds, output }) {
          const project = String(news.project);
          const body = desiredBody(yield* nameOrPhysical(news.name, id, instanceId), news);

          // Observe — by id in state, then by name (a lost state write).
          let insight =
            (output && output.project === project
              ? yield* getById(project, output.id)
              : undefined) ?? (yield* findByName(project, body.name));

          // Ensure.
          if (!insight) {
            return yield* toAttrs(project, yield* create({ project_id: project, ...body }));
          }

          // Sync — PATCH the whole desired body when anything differs, or
          // when a value inside it was removed since the last deploy.
          if (
            !inSync(body, insight) ||
            dropsNestedValue(olds && desiredBody(body.name, olds), body)
          ) {
            const current = yield* toAttrs(project, insight);
            insight = yield* patch({ project_id: project, id: String(current.id), ...body });
          }
          return yield* toAttrs(project, insight);
        }),
        delete: Effect.fn(function* ({ output }) {
          // PostHog forbids hard deletes of insights: soft-delete like the UI.
          yield* patch({ project_id: output.project, id: String(output.id), deleted: true }).pipe(
            Effect.catchTag("NotFound", () => Effect.void),
          );
        }),
        lookup: Effect.fn(function* (props) {
          const project = String(props.project);
          const insight =
            "id" in props
              ? yield* getById(project, props.id)
              : "shortId" in props
                ? yield* findOne(
                    project,
                    { short_id: props.shortId },
                    (candidate) => candidate.short_id === props.shortId,
                  )
                : yield* findByName(project, props.name);
          return insight ? yield* toAttrs(project, insight) : undefined;
        }),
      };
    }),
  );
