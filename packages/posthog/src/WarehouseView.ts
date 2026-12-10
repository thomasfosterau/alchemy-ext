import * as Views from "@distilled.cloud/posthog/warehouse_saved_queries";
import { unownedUnlessPrevious } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import type { Providers } from "./Providers.ts";

/** How often a materialized view refreshes. */
export type WarehouseViewSyncFrequency = Views.SavedQuerySyncFrequencyEnum;

export interface WarehouseViewProps {
  /**
   * ID of the project the view belongs to, e.g. `project.id`. Changing it
   * triggers a replacement.
   */
  project: number | string;
  /**
   * View name: the table name queries use. Letters, digits and `_`.
   * Changing it triggers a replacement, which breaks queries that read the
   * old name.
   */
  name: string;
  /** HogQL `select` the view runs. */
  query: string;
  /** What the view holds. */
  description?: string;
  /**
   * How often PostHog refreshes the view's materialized table. Left out,
   * the setting is not managed.
   */
  syncFrequency?: WarehouseViewSyncFrequency;
}

export interface WarehouseViewAttributes {
  /** View ID (a UUID). */
  id: string;
  /** ID of the project the view belongs to. */
  project: string;
  /** View name. */
  name: string;
  /** Whether the view is materialized into a table. */
  materialized: boolean;
  /** Status of the last materialization run. */
  status: string | undefined;
}

export type WarehouseView = Resource<
  "PostHog.WarehouseView",
  WarehouseViewProps,
  WarehouseViewAttributes,
  never,
  Providers,
  WarehouseViewLookup
>;

/** Props for {@link WarehouseView.lookup}: find a view by name. */
export interface WarehouseViewLookup {
  /** ID of the project the view belongs to. */
  project: number | string;
  /** View name. */
  name: string;
}

/** PostHog returned a view without its id. */
export class WarehouseViewUnexpectedResponse extends Data.TaggedError(
  "WarehouseViewUnexpectedResponse",
)<{ readonly message: string }> {}

/**
 * A PostHog data warehouse view: a saved HogQL query other queries,
 * insights and endpoints can select from like a table, optionally
 * materialized on a schedule.
 *
 * Deleting the resource deletes the view; PostHog refuses while other
 * views depend on it.
 * @see https://posthog.com/docs/data-warehouse/views
 *
 * ### Creating a View
 * **Example:** Paying customers, refreshed daily
 * ```typescript
 * yield* PostHog.WarehouseView("PayingCustomers", {
 *   project: project.id,
 *   name: "paying_customers",
 *   query: "select customer_id, email from stripe_customer where delinquent = false",
 *   syncFrequency: "24hour",
 * });
 * ```
 *
 * @resource
 * @product Data Warehouse
 */
export const WarehouseView = Resource<WarehouseView>("PostHog.WarehouseView");

/** HogQL compares as text, so ignore whitespace PostHog may reformat. */
const sameQuery = (a: string, b: string | undefined) =>
  b !== undefined && a.trim().replace(/\s+/g, " ") === b.trim().replace(/\s+/g, " ");

const toAttrs = Effect.fn(function* (project: string, view: Views.DataWarehouseSavedQueryOutput) {
  if (view.id === undefined) {
    return yield* new WarehouseViewUnexpectedResponse({
      message: `PostHog returned a warehouse view without an id in project ${project}`,
    });
  }
  return {
    id: view.id,
    project,
    name: view.name ?? "",
    materialized: view.is_materialized ?? false,
    status: view.status ?? undefined,
  } satisfies WarehouseViewAttributes;
});

export const WarehouseViewProvider = () =>
  Provider.effect(
    WarehouseView,
    Effect.gen(function* () {
      const create = yield* Views.createWarehouseSavedQuery;
      const get = yield* Views.getWarehouseSavedQuery;
      const list = yield* Views.listWarehouseSavedQueries;
      const patch = yield* Views.updateWarehouseSavedQueriesPartial;
      const del = yield* Views.warehouseSavedQueriesDestroy;

      const getById = (project: string, id: string) =>
        get({ project_id: project, id }).pipe(
          Effect.map((view) => (view.deleted ? undefined : view)),
          Effect.catchTag("NotFound", () => Effect.undefined),
        );

      // Names are unique: they're table names. The list pages by number.
      const findByName = Effect.fn(function* (project: string, name: string) {
        for (let page = 1; ; page++) {
          const { results = [], next } = yield* list({ project_id: project, search: name, page });
          const match = results.find((view) => view.name === name);
          if (match?.id !== undefined) return yield* getById(project, match.id);
          if (!next || results.length === 0) return undefined;
        }
      });

      const inSync = (props: WarehouseViewProps, view: Views.DataWarehouseSavedQueryOutput) =>
        sameQuery(props.query, view.query?.query) &&
        (props.description === undefined || (view.description ?? "") === props.description) &&
        (props.syncFrequency === undefined || view.sync_frequency === props.syncFrequency);

      const body = (props: WarehouseViewProps) => ({
        query: { kind: "HogQLQuery", query: props.query },
        ...(props.description !== undefined ? { description: props.description } : {}),
        ...(props.syncFrequency !== undefined ? { sync_frequency: props.syncFrequency } : {}),
      });

      return {
        stables: ["id", "project", "name"],
        diff: Effect.fn(function* ({ news, output }) {
          if (!isResolved(news) || !output) return undefined;
          if (String(news.project) !== output.project || news.name !== output.name) {
            return { action: "replace" } as const;
          }
          return undefined;
        }),
        read: Effect.fn(function* ({ olds, output, previous }) {
          if (output) {
            const view = yield* getById(output.project, output.id);
            return view ? yield* toAttrs(output.project, view) : undefined;
          }
          if (!olds) return undefined;
          const project = String(olds.project);
          const view = yield* findByName(project, olds.name);
          if (!view) return undefined;
          return unownedUnlessPrevious(yield* toAttrs(project, view), previous, "id");
        }),
        reconcile: Effect.fn(function* ({ news, output }) {
          const project = String(news.project);

          // Observe — by id in state, then by name (a lost state write).
          let view =
            (output && output.project === project
              ? yield* getById(project, output.id)
              : undefined) ?? (yield* findByName(project, news.name));

          // Ensure.
          if (!view) {
            return yield* toAttrs(
              project,
              yield* create({ project_id: project, name: news.name, ...body(news) }),
            );
          }

          // Sync.
          if (!inSync(news, view)) {
            const current = yield* toAttrs(project, view);
            view = yield* patch({ project_id: project, id: current.id, ...body(news) });
          }
          return yield* toAttrs(project, view);
        }),
        delete: Effect.fn(function* ({ output }) {
          yield* del({ project_id: output.project, id: output.id }).pipe(
            Effect.catchTag("NotFound", () => Effect.void),
          );
        }),
        lookup: Effect.fn(function* ({ project, name }) {
          const view = yield* findByName(String(project), name);
          return view ? yield* toAttrs(String(project), view) : undefined;
        }),
      };
    }),
  );
