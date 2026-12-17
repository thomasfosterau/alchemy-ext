import * as Cohorts from "@distilled.cloud/posthog/cohorts";
import { unownedUnlessPrevious } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import { dropsNestedValue, findOnly, isSubset, nameOrPhysical } from "./internal.ts";
import type { Providers } from "./Providers.ts";

/** A cohort's matching rules: a tree of AND/OR groups of property, behavioral and cohort filters. */
export type CohortFilters = Cohorts.CohortFilters;

export interface CohortProps {
  /**
   * ID of the project the cohort belongs to, e.g. `project.id`. Changing it
   * triggers a replacement.
   */
  project: number | string;
  /**
   * Cohort name. PostHog allows several cohorts with one name; the
   * provider only adopts an existing cohort whose name is unambiguous.
   *
   * @default ${stack}-${id}-${stage}-${suffix}
   */
  name?: string;
  /** What the cohort holds. */
  description?: string;
  /**
   * Who is in the cohort. PostHog recalculates membership in the
   * background after a change.
   */
  filters: CohortFilters;
}

export interface CohortAttributes {
  /** Cohort ID, used in feature flag and insight filters (`type: "cohort"`). */
  id: number;
  /** ID of the project the cohort belongs to. */
  project: string;
  /** Cohort name. */
  name: string;
}

export type Cohort = Resource<
  "PostHog.Cohort",
  CohortProps,
  CohortAttributes,
  never,
  Providers,
  CohortLookup
>;

/** Props for {@link Cohort.lookup}: find a cohort by id. */
export interface CohortLookup {
  /** ID of the project the cohort belongs to. */
  project: number | string;
  /** Cohort ID. */
  id: number;
}

/** PostHog returned a cohort without its id. */
export class CohortUnexpectedResponse extends Data.TaggedError("CohortUnexpectedResponse")<{
  readonly message: string;
}> {}

/**
 * A dynamic PostHog cohort: the persons who match a set of property and
 * behavioral filters, recalculated as events come in. Feature flags,
 * insights and surveys can target it by id.
 *
 * Deleting the resource soft-deletes the cohort,
 * as the PostHog UI does.
 * @see https://posthog.com/docs/data/cohorts
 *
 * ### Creating a Cohort
 * **Example:** Users on the Pro plan
 * ```typescript
 * const pro = yield* PostHog.Cohort("ProUsers", {
 *   project: project.id,
 *   name: "Pro users",
 *   filters: {
 *     properties: {
 *       type: "OR",
 *       values: [
 *         {
 *           type: "AND",
 *           values: [{ type: "person", key: "plan", operator: "exact", value: ["pro"] }],
 *         },
 *       ],
 *     },
 *   },
 * });
 * ```
 *
 * ### Using the Cohort
 * **Example:** Roll a flag out to the cohort
 * ```typescript
 * yield* PostHog.FeatureFlag("ProBeta", {
 *   project: project.id,
 *   key: "pro-beta",
 *   conditions: [
 *     { properties: [{ key: "id", type: "cohort", value: pro.id }], rolloutPercentage: 100 },
 *   ],
 * });
 * ```
 *
 * @resource
 * @product Product Analytics
 */
export const Cohort = Resource<Cohort>("PostHog.Cohort");

const toAttrs = Effect.fn(function* (project: string, cohort: Cohorts.CohortOutput) {
  if (cohort.id === undefined) {
    return yield* new CohortUnexpectedResponse({
      message: `PostHog returned a cohort without an id in project ${project}`,
    });
  }
  return { id: cohort.id, project, name: cohort.name ?? "" } satisfies CohortAttributes;
});

export const CohortProvider = () =>
  Provider.effect(
    Cohort,
    Effect.gen(function* () {
      const create = yield* Cohorts.createCohort;
      const get = yield* Cohorts.getCohort;
      const patch = yield* Cohorts.updateCohortsPartial;

      const getById = (project: string, id: number) =>
        get({ project_id: project, id }).pipe(
          Effect.map((cohort) => (cohort.deleted ? undefined : cohort)),
          Effect.catchTag("NotFound", () => Effect.undefined),
        );

      const list = yield* Cohorts.listCohorts;

      // Names are not unique: only an unambiguous match is adopted.
      const findByName = (project: string, name: string) =>
        findOnly(
          (paging) => list({ project_id: project, search: name, ...paging }),
          (cohort) => cohort.name === name && !cohort.deleted,
        );

      const desiredBody = (name: string, props: CohortProps) => ({
        name,
        description: props.description ?? "",
        filters: props.filters,
      });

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
            const cohort = yield* getById(output.project, output.id);
            return cohort ? yield* toAttrs(output.project, cohort) : undefined;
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
          const listed =
            (output && output.project === project
              ? yield* getById(project, output.id)
              : undefined) ?? (yield* findByName(project, body.name));
          // The list omits nothing `filters` needs, but read the full cohort.
          const cohort = listed?.id !== undefined ? yield* getById(project, listed.id) : undefined;

          // Ensure.
          if (!cohort) {
            return yield* toAttrs(project, yield* create({ project_id: project, ...body }));
          }

          // Sync — also when a value inside a field was removed since the
          // last deploy.
          if (
            isSubset(body, cohort) &&
            !dropsNestedValue(olds && desiredBody(body.name, olds), body)
          ) {
            return yield* toAttrs(project, cohort);
          }
          const current = yield* toAttrs(project, cohort);
          return yield* toAttrs(
            project,
            yield* patch({ project_id: project, id: current.id, ...body }),
          );
        }),
        delete: Effect.fn(function* ({ output }) {
          // PostHog forbids hard deletes of cohorts: soft-delete like the UI.
          yield* patch({ project_id: output.project, id: output.id, deleted: true }).pipe(
            Effect.catchTag("NotFound", () => Effect.void),
          );
        }),
        lookup: Effect.fn(function* ({ project, id }) {
          const cohort = yield* getById(String(project), id);
          return cohort ? yield* toAttrs(String(project), cohort) : undefined;
        }),
      };
    }),
  );
