import * as Sentry from "@distilled.cloud/sentry";
import { unownedUnlessPrevious } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import type { Providers } from "./Providers.ts";

/**
 * What the monitor measures: a dataset, an aggregate over it, a search query
 * and a time window in seconds, e.g.
 * `{ dataset: "events", aggregate: "count()", query: "is:unresolved",
 * time_window: 3600, environment: null, event_types: ["error"] }`.
 */
export type MetricMonitorDataSource =
  Sentry.CreateOrganizationProjectDetectorRequestDataSourcesItem;

/**
 * How issues are detected: `{ detectionType: "static" }` for a threshold,
 * `{ detectionType: "percent", comparisonDelta: 3600 }` for a change against
 * an earlier window, or `{ detectionType: "dynamic", ... }` for anomaly
 * detection.
 */
export type MetricMonitorConfig = Sentry.CreateOrganizationProjectDetectorRequestConfigMap;

/**
 * When to open an issue and at what priority, e.g. `{ logicType: "any",
 * conditions: [{ type: "gt", comparison: 100, conditionResult: 75 }] }`
 * (75 is high priority, 50 medium).
 */
export type MetricMonitorConditionGroup =
  Sentry.CreateOrganizationProjectDetectorRequestConditionGroup;

export interface MetricMonitorProps {
  /**
   * Slug of the organization that owns the project. Changing it triggers a
   * replacement.
   */
  organization: string;
  /**
   * Slug of the project the monitor watches. Changing it triggers a
   * replacement.
   */
  project: string;
  /**
   * Name of the monitor, used in the issues it opens.
   *
   * @default the resource's logical id
   */
  name?: string;
  /** Description added to the issues the monitor opens. */
  description?: string | null;
  /** What the monitor measures. */
  dataSource: MetricMonitorDataSource;
  /**
   * How issues are detected.
   *
   * @default { detectionType: "static" }
   */
  config?: MetricMonitorConfig;
  /** When to open an issue and at what priority. */
  conditionGroup: MetricMonitorConditionGroup;
  /**
   * Whether the monitor is evaluated.
   *
   * @default true
   */
  enabled?: boolean;
  /**
   * Owner of the issues the monitor opens, as `team:<id>` or `user:<id>`.
   */
  owner?: string | null;
}

export interface MetricMonitorAttributes {
  /** Monitor ID. Pass it to an {@link Alert}'s `monitors`. */
  id: string;
  /** Name of the monitor. */
  name: string;
  /** Slug of the organization that owns the project. */
  organization: string;
  /** Slug of the project the monitor watches. */
  project: string;
  /** ID of the project the monitor watches. */
  projectId: string | null;
  /** Type of the monitor (`metric_issue`). */
  type: string;
  /** Whether the monitor is evaluated. */
  enabled: boolean;
  /** IDs of the alerts connected to the monitor. */
  workflowIds: string[];
  /** When the monitor was created (ISO 8601). */
  dateCreated: string;
}

export type MetricMonitor = Resource<
  "Sentry.MetricMonitor",
  MetricMonitorProps,
  MetricMonitorAttributes,
  never,
  Providers
>;

/**
 * A Sentry metric monitor: opens an issue when a metric over errors, spans,
 * logs, application metrics or sessions crosses a threshold. Connect it to
 * an {@link Alert} to get notified.
 *
 * Monitors replace Sentry's metric alert rules.
 * @see https://docs.sentry.io/api/monitors/create-a-monitor-for-a-project/
 *
 * ### Creating a Metric Monitor
 * **Example:** Error count above a threshold
 * ```typescript
 * const errors = yield* Sentry.MetricMonitor("ErrorSpike", {
 *   organization: "acme",
 *   project: project.slug,
 *   dataSource: {
 *     dataset: "events",
 *     aggregate: "count()",
 *     query: "is:unresolved",
 *     time_window: 3600,
 *     environment: "production",
 *     event_types: ["error"],
 *   },
 *   conditionGroup: {
 *     logicType: "any",
 *     conditions: [{ type: "gt", comparison: 100, conditionResult: 75 }],
 *   },
 * });
 * ```
 *
 * **Example:** Slow p95 latency on transactions
 * ```typescript
 * const latency = yield* Sentry.MetricMonitor("SlowApi", {
 *   organization: "acme",
 *   project: project.slug,
 *   dataSource: {
 *     dataset: "events_analytics_platform",
 *     aggregate: "p95(span.duration)",
 *     query: "is_transaction:true",
 *     time_window: 900,
 *     environment: null,
 *     event_types: ["trace_item_span"],
 *   },
 *   conditionGroup: {
 *     logicType: "any",
 *     conditions: [{ type: "gt", comparison: 2000, conditionResult: 50 }],
 *   },
 * });
 * ```
 *
 * @resource
 * @product Monitors
 */
export const MetricMonitor = Resource<MetricMonitor>("Sentry.MetricMonitor");

type DetectorResponse = Sentry.GetOrganizationDetectorResponse;

const toAttrs = (
  organization: string,
  project: string,
  detector: DetectorResponse,
): MetricMonitorAttributes => ({
  id: detector.id,
  name: detector.name,
  organization,
  project,
  projectId: detector.projectId,
  type: detector.type,
  enabled: detector.enabled,
  workflowIds: (detector.workflowIds ?? []).map(String),
  dateCreated: detector.dateCreated,
});

export const MetricMonitorProvider = () =>
  Provider.effect(
    MetricMonitor,
    Effect.gen(function* () {
      const create = yield* Sentry.createOrganizationProjectDetector;
      const get = yield* Sentry.getOrganizationDetector;
      const list = yield* Sentry.listOrganizationDetectors;
      const update = yield* Sentry.updateOrganizationDetector;
      const del = yield* Sentry.deleteOrganizationDetector;

      const getById = (organization: string, id: string) =>
        get({ organization_id_or_slug: organization, detector_id: Number(id) }).pipe(
          Effect.catchTag("NotFound", () => Effect.undefined),
        );

      // Monitors have no client-chosen identifier, so without state the
      // only handle is the name within the project.
      const findByName = (organization: string, project: string, name: string) =>
        list({
          organization_id_or_slug: organization,
          project: [project],
          query: name,
          type: ["metric_issue"],
        }).pipe(
          Effect.map((detectors) => detectors.find((detector) => detector.name === name)),
          Effect.catchTag("NotFound", () => Effect.undefined),
        );

      const body = (id: string, props: MetricMonitorProps) => ({
        name: props.name ?? id,
        type: "metric_issue",
        dataSources: [props.dataSource],
        config: props.config ?? { detectionType: "static" },
        conditionGroup: props.conditionGroup,
        enabled: props.enabled ?? true,
        ...(props.description !== undefined ? { description: props.description } : {}),
        ...(props.owner !== undefined ? { owner: props.owner } : {}),
      });

      return {
        stables: ["id", "organization", "project", "projectId", "type"],
        diff: Effect.fn(function* ({ news, output }) {
          if (!isResolved(news)) return undefined;
          if (
            output &&
            (news.organization !== output.organization || news.project !== output.project)
          ) {
            return { action: "replace" } as const;
          }
          return undefined;
        }),
        read: Effect.fn(function* ({ id, olds, output, previous }) {
          if (output) {
            const detector = yield* getById(output.organization, output.id);
            return detector ? toAttrs(output.organization, output.project, detector) : undefined;
          }
          if (!olds) return undefined;
          const found = yield* findByName(olds.organization, olds.project, olds.name ?? id);
          if (!found) return undefined;
          return unownedUnlessPrevious(
            toAttrs(olds.organization, olds.project, found as DetectorResponse),
            previous,
            "id",
          );
        }),
        reconcile: Effect.fn(function* ({ id, news, output }) {
          const { organization, project } = news;
          const desired = body(id, news);

          // Observe — the monitor in state, if it still exists.
          let detector =
            output && output.organization === organization && output.project === project
              ? yield* getById(organization, output.id)
              : undefined;

          if (!detector) {
            // Ensure — create it.
            detector = yield* create({
              organization_id_or_slug: organization,
              project_id_or_slug: project,
              ...desired,
            });
          } else {
            // Sync — the API reshapes data sources and conditions on the way
            // back (query subscriptions, condition ids), so a field-by-field
            // comparison isn't reliable. reconcile only runs when props
            // changed, so send the whole desired monitor. Connected alerts
            // are left alone: an Alert owns that link.
            detector = yield* update({
              organization_id_or_slug: organization,
              detector_id: Number(detector.id),
              ...desired,
            });
          }

          return toAttrs(organization, project, detector);
        }),
        delete: Effect.fn(function* ({ output }) {
          yield* del({
            organization_id_or_slug: output.organization,
            detector_id: Number(output.id),
          }).pipe(Effect.catchTag("NotFound", () => Effect.void));
        }),
      };
    }),
  );
