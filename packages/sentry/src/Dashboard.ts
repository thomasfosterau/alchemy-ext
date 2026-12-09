import * as Sentry from "@distilled.cloud/sentry";
import { unownedUnlessPrevious } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import type { Providers } from "./Providers.ts";

/**
 * A chart, table or big number on the dashboard, e.g.
 * `{ title: "Errors", display_type: "line", widget_type: "error-events",
 * queries: [{ name: "", conditions: "", fields: ["count()"], aggregates:
 * ["count()"], columns: [], orderby: "" }], layout: { x: 0, y: 0, w: 2, h: 2 }
 * }`.
 */
export type DashboardWidget = Sentry.CreateOrganizationDashboardRequestWidgetsItem;

export interface DashboardPermissions {
  /** Whether every member of the organization can edit the dashboard. */
  isEditableByEveryone: boolean;
  /** IDs of the teams that can edit it when not everyone can. */
  teamsWithEditAccess?: (string | number)[];
}

export interface DashboardProps {
  /**
   * Slug of the organization that owns the dashboard. Changing it triggers
   * a replacement.
   */
  organization: string;
  /**
   * Title of the dashboard. Titles are unique within an organization.
   *
   * @default the resource's logical id
   */
  title?: string;
  /**
   * Widgets on the dashboard. Alchemy replaces the whole list on update.
   *
   * @default []
   */
  widgets?: DashboardWidget[];
  /**
   * IDs of the projects the dashboard is filtered to, e.g. a
   * {@link Project}'s `id`. `[-1]` selects all projects.
   *
   * @default [] (the projects the viewer is a member of)
   */
  projects?: (string | number)[];
  /** Environments the dashboard is filtered to. */
  environment?: string[];
  /** Default relative time range, e.g. `24h` or `14d`. */
  period?: string;
  /** Saved filters, such as `{ release: ["1.2.0"] }`. */
  filters?: Record<string, unknown>;
  /** Show times in UTC. */
  utc?: boolean;
  /** Who can edit the dashboard. */
  permissions?: DashboardPermissions;
}

export interface DashboardAttributes {
  /** Dashboard ID. */
  id: string;
  /** Title of the dashboard. */
  title: string;
  /** Slug of the organization that owns the dashboard. */
  organization: string;
  /** Number of widgets on the dashboard. */
  widgetCount: number;
  /** When the dashboard was created (ISO 8601). */
  dateCreated: string;
}

export type Dashboard = Resource<
  "Sentry.Dashboard",
  DashboardProps,
  DashboardAttributes,
  never,
  Providers
>;

/**
 * A Sentry custom dashboard: a grid of widgets querying errors, spans,
 * logs, releases and other datasets.
 * @see https://docs.sentry.io/api/dashboards/
 *
 * ### Creating a Dashboard
 * **Example:** Error count and p95 latency for one project
 * ```typescript
 * const dashboard = yield* Sentry.Dashboard("ApiHealth", {
 *   organization: "acme",
 *   title: "API health",
 *   projects: [project.id],
 *   period: "24h",
 *   widgets: [
 *     {
 *       title: "Errors",
 *       display_type: "line",
 *       widget_type: "error-events",
 *       interval: "1h",
 *       queries: [
 *         { name: "", conditions: "", fields: ["count()"], aggregates: ["count()"], columns: [], orderby: "" },
 *       ],
 *       layout: { x: 0, y: 0, w: 3, h: 2 },
 *     },
 *     {
 *       title: "p95 latency",
 *       display_type: "big_number",
 *       widget_type: "spans",
 *       queries: [
 *         {
 *           name: "",
 *           conditions: "is_transaction:true",
 *           fields: ["p95(span.duration)"],
 *           aggregates: ["p95(span.duration)"],
 *           columns: [],
 *           orderby: "",
 *         },
 *       ],
 *       layout: { x: 3, y: 0, w: 1, h: 1 },
 *     },
 *   ],
 * });
 * ```
 *
 * @resource
 * @product Dashboards
 */
export const Dashboard = Resource<Dashboard>("Sentry.Dashboard");

type DashboardResponse = Sentry.GetOrganizationDashboardResponse;

const toAttrs = (organization: string, dashboard: DashboardResponse): DashboardAttributes => ({
  id: dashboard.id,
  title: dashboard.title,
  organization,
  widgetCount: dashboard.widgets.length,
  dateCreated: dashboard.dateCreated,
});

export const DashboardProvider = () =>
  Provider.effect(
    Dashboard,
    Effect.gen(function* () {
      const create = yield* Sentry.createOrganizationDashboard;
      const get = yield* Sentry.getOrganizationDashboard;
      const list = yield* Sentry.listOrganizationDashboards;
      const update = yield* Sentry.updateOrganizationDashboard;
      const del = yield* Sentry.deleteOrganizationDashboard;

      const getById = (organization: string, id: string) =>
        get({ organization_id_or_slug: organization, dashboard_id: Number(id) }).pipe(
          Effect.catchTag("NotFound", () => Effect.undefined),
        );

      const findByTitle = (organization: string, title: string) =>
        list({ organization_id_or_slug: organization, query: title }).pipe(
          Effect.map((dashboards) => dashboards.find((dashboard) => dashboard.title === title)),
          Effect.flatMap((found) =>
            found ? getById(organization, found.id) : Effect.succeed(undefined),
          ),
          Effect.catchTag("NotFound", () => Effect.undefined),
        );

      const body = (id: string, props: DashboardProps) => ({
        title: props.title ?? id,
        widgets: props.widgets ?? [],
        projects: (props.projects ?? []).map(Number),
        ...(props.environment !== undefined ? { environment: props.environment } : {}),
        ...(props.period !== undefined ? { period: props.period } : {}),
        ...(props.filters !== undefined ? { filters: props.filters } : {}),
        ...(props.utc !== undefined ? { utc: props.utc } : {}),
        ...(props.permissions !== undefined
          ? {
              permissions: {
                is_editable_by_everyone: props.permissions.isEditableByEveryone,
                teams_with_edit_access: (props.permissions.teamsWithEditAccess ?? []).map(Number),
              },
            }
          : {}),
      });

      return {
        stables: ["id", "organization"],
        diff: Effect.fn(function* ({ news, output }) {
          if (!isResolved(news)) return undefined;
          if (output && news.organization !== output.organization) {
            return { action: "replace" } as const;
          }
          return undefined;
        }),
        read: Effect.fn(function* ({ id, olds, output, previous }) {
          if (output) {
            const dashboard = yield* getById(output.organization, output.id);
            return dashboard ? toAttrs(output.organization, dashboard) : undefined;
          }
          if (!olds) return undefined;
          const found = yield* findByTitle(olds.organization, olds.title ?? id);
          if (!found) return undefined;
          return unownedUnlessPrevious(toAttrs(olds.organization, found), previous, "id");
        }),
        reconcile: Effect.fn(function* ({ id, news, output }) {
          const organization = news.organization;
          const desired = body(id, news);

          // Observe — the dashboard in state, if it still exists.
          let dashboard =
            output && output.organization === organization
              ? yield* getById(organization, output.id)
              : undefined;

          // Ensure — create it. Titles are unique, so a BadRequest may be a
          // racing create (or a retry after a lost state write): take over
          // the dashboard with our title if there is one, then sync it.
          let created = false;
          if (!dashboard) {
            dashboard = yield* create({ organization_id_or_slug: organization, ...desired }).pipe(
              Effect.map((response) => {
                created = true;
                return response;
              }),
              Effect.catchTag("BadRequest", (error) =>
                findByTitle(organization, desired.title).pipe(
                  Effect.flatMap((found) => (found ? Effect.succeed(found) : Effect.fail(error))),
                ),
              ),
            );
          }

          // Sync — PUT replaces the dashboard, widgets included. Sentry
          // keys widgets by id, and the desired widgets carry none, so the
          // widget list is rewritten whenever props change.
          if (!created) {
            // The generated update type requires `layout.min_h`, which the
            // create type lacks; Sentry treats it as optional.
            dashboard = yield* update({
              organization_id_or_slug: organization,
              dashboard_id: Number(dashboard.id),
              ...desired,
            } as Sentry.UpdateOrganizationDashboardRequest);
          }

          return toAttrs(organization, dashboard);
        }),
        delete: Effect.fn(function* ({ output }) {
          yield* del({
            organization_id_or_slug: output.organization,
            dashboard_id: Number(output.id),
          }).pipe(Effect.catchTag("NotFound", () => Effect.void));
        }),
      };
    }),
  );
