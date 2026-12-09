import * as Dashboards from "@distilled.cloud/posthog/dashboards";
import { unownedUnlessPrevious } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import type { Providers } from "./Providers.ts";

export interface DashboardProps {
  /**
   * ID of the project the dashboard belongs to, e.g. `project.id`.
   * Changing it triggers a replacement.
   */
  project: number | string;
  /**
   * Dashboard name.
   *
   * @default ${stack}-${id}-${stage}-${suffix}
   */
  name?: string;
  /** Description of the dashboard, shown under its name. */
  description?: string;
  /** Pin the dashboard to the top of the dashboard list. */
  pinned?: boolean;
  /** Tags on the dashboard. */
  tags?: string[];
}

export interface DashboardAttributes {
  /** Dashboard ID. */
  id: number;
  /** ID of the project the dashboard belongs to. */
  project: string;
  /** Dashboard name. */
  name: string;
  /** Description of the dashboard. */
  description: string;
  /** Whether the dashboard is pinned. */
  pinned: boolean;
  /** Tags on the dashboard. */
  tags: string[];
  /** When the dashboard was created (ISO 8601). */
  createdAt: string | undefined;
}

export type Dashboard = Resource<
  "PostHog.Dashboard",
  DashboardProps,
  DashboardAttributes,
  never,
  Providers,
  DashboardLookup
>;

/** Props for {@link Dashboard.lookup}: find a dashboard by id or by name. */
export type DashboardLookup =
  | { project: number | string; id: number }
  | { project: number | string; name: string };

/** PostHog returned a dashboard without its id. */
export class DashboardUnexpectedResponse extends Data.TaggedError("DashboardUnexpectedResponse")<{
  readonly message: string;
}> {}

/**
 * A PostHog dashboard: a named page of insight tiles.
 *
 * The resource manages the dashboard itself, not its tiles; add insights in
 * the PostHog UI. Deleting the resource soft-deletes the dashboard, as the
 * UI does. Use `RemovalPolicy.retain()` to keep it when the resource is
 * removed from the stack.
 * @see https://posthog.com/docs/api/dashboards
 *
 * ### Creating a Dashboard
 * **Example:** Pinned dashboard
 * ```typescript
 * yield* PostHog.Dashboard("Overview", {
 *   project: project.id,
 *   name: "Overview",
 *   description: "Traffic and sign-ups",
 *   pinned: true,
 * });
 * ```
 *
 * ### Looking up an existing Dashboard
 * **Example:** Reference a dashboard built in the PostHog UI
 * ```typescript
 * const dashboard = PostHog.Dashboard.lookup({ project: 12345, name: "Overview" });
 * ```
 *
 * @resource
 * @product Dashboard
 */
export const Dashboard = Resource<Dashboard>("PostHog.Dashboard");

const sameTags = (desired: string[] | undefined, observed: readonly unknown[] | undefined) =>
  desired === undefined ||
  [...desired].sort().join("\u0000") === (observed ?? []).map(String).sort().join("\u0000");

const toAttrs = Effect.fn(function* (
  project: string,
  dashboard: Dashboards.DashboardOutput | Dashboards.DashboardBasic,
) {
  if (dashboard.id === undefined) {
    return yield* new DashboardUnexpectedResponse({
      message: `PostHog returned a dashboard without an id in project ${project}`,
    });
  }
  return {
    id: dashboard.id,
    project,
    name: dashboard.name ?? "",
    description: dashboard.description ?? "",
    pinned: dashboard.pinned ?? false,
    tags: (dashboard.tags ?? []).map(String),
    createdAt: dashboard.created_at,
  } satisfies DashboardAttributes;
});

export const DashboardProvider = () =>
  Provider.effect(
    Dashboard,
    Effect.gen(function* () {
      const create = yield* Dashboards.createDashboard;
      const get = yield* Dashboards.getDashboard;
      const list = yield* Dashboards.listDashboards;
      const patch = yield* Dashboards.updateDashboardsPartial;

      // Tile results are not needed, and can be slow to compute.
      const getById = (project: string, id: number) =>
        get({ project_id: project, id, omit_tile_results: true }).pipe(
          Effect.map((dashboard) => (dashboard.deleted ? undefined : dashboard)),
          Effect.catchTag("NotFound", () => Effect.undefined),
        );

      // Names are not unique: only an unambiguous match is adopted.
      const findByName = Effect.fn(function* (project: string, name: string) {
        const page = yield* list({ project_id: project, search: name, limit: 100 });
        const matches = (page.results ?? []).filter(
          (dashboard) => dashboard.name === name && !dashboard.deleted,
        );
        return matches.length === 1 ? matches[0] : undefined;
      });

      const desiredName = (id: string, instanceId: string, props: DashboardProps | undefined) =>
        props?.name ? Effect.succeed(props.name) : createPhysicalName({ id, instanceId });

      return {
        stables: ["id", "project"],
        diff: Effect.fn(function* ({ news, output }) {
          if (!isResolved(news)) return undefined;
          if (output && String(news.project) !== output.project) {
            return { action: "replace" } as const;
          }
          return undefined;
        }),
        read: Effect.fn(function* ({ id, instanceId, olds, output, previous }) {
          if (output) {
            const dashboard = yield* getById(output.project, output.id);
            return dashboard ? yield* toAttrs(output.project, dashboard) : undefined;
          }
          if (!olds) return undefined;
          const project = String(olds.project);
          const match = yield* findByName(project, yield* desiredName(id, instanceId, olds));
          if (!match) return undefined;
          return unownedUnlessPrevious(yield* toAttrs(project, match), previous, "id");
        }),
        reconcile: Effect.fn(function* ({ id, instanceId, news, output }) {
          const project = String(news.project);
          const name = yield* desiredName(id, instanceId, news);

          // Observe — by id in state, then by name (a lost state write).
          let dashboard: Dashboards.DashboardOutput | Dashboards.DashboardBasic | undefined =
            (output && output.project === project
              ? yield* getById(project, output.id)
              : undefined) ?? (yield* findByName(project, name));

          // Ensure.
          if (!dashboard) {
            dashboard = yield* create({
              project_id: project,
              name,
              ...(news.description !== undefined ? { description: news.description } : {}),
              ...(news.pinned !== undefined ? { pinned: news.pinned } : {}),
              ...(news.tags !== undefined ? { tags: news.tags } : {}),
            });
          }

          // Sync — PATCH only the fields that differ.
          const delta = {
            ...(dashboard.name !== name ? { name } : {}),
            ...(news.description !== undefined && (dashboard.description ?? "") !== news.description
              ? { description: news.description }
              : {}),
            ...(news.pinned !== undefined && (dashboard.pinned ?? false) !== news.pinned
              ? { pinned: news.pinned }
              : {}),
            ...(!sameTags(news.tags, dashboard.tags) ? { tags: news.tags } : {}),
          };
          if (Object.keys(delta).length > 0) {
            const current = yield* toAttrs(project, dashboard);
            dashboard = yield* patch({ project_id: project, id: current.id, ...delta });
          }

          return yield* toAttrs(project, dashboard);
        }),
        delete: Effect.fn(function* ({ output }) {
          // PostHog forbids hard deletes of dashboards: soft-delete like the
          // UI. The partial update type omits `deleted`, but the API takes it.
          yield* patch({
            project_id: output.project,
            id: output.id,
            deleted: true,
          } as Dashboards.UpdateDashboardsPartialRequest).pipe(
            Effect.catchTag("NotFound", () => Effect.void),
          );
        }),
        lookup: Effect.fn(function* (props) {
          const project = String(props.project);
          const dashboard =
            "id" in props
              ? yield* getById(project, props.id)
              : yield* findByName(project, props.name);
          return dashboard ? yield* toAttrs(project, dashboard) : undefined;
        }),
      };
    }),
  );
