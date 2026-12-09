import * as Flags from "@distilled.cloud/posthog/feature_flags";
import { unownedUnlessPrevious } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import type { Providers } from "./Providers.ts";

/** A property condition in a release condition group. */
export type FeatureFlagProperty = Flags.FeatureFlagFilterPropertySchema;

/** A release condition group: who matches, and what share of them get the flag. */
export interface FeatureFlagCondition {
  /** Property conditions, all of which must match. Empty matches everyone. */
  properties?: FeatureFlagProperty[];
  /** Share of matching users who get the flag, 0 to 100. */
  rolloutPercentage?: number;
  /** For a multivariate flag, force matching users onto this variant. */
  variant?: string;
  /** Display-only name for the group. */
  description?: string;
}

/** A variant of a multivariate flag. */
export interface FeatureFlagVariant {
  /** Variant key, returned to SDKs. */
  key: string;
  /** Human-readable name. */
  name?: string;
  /** Share of users who get this variant. Variants must add up to 100. */
  rolloutPercentage: number;
}

export interface FeatureFlagProps {
  /**
   * ID of the project the flag belongs to, e.g. `project.id`. Changing it
   * triggers a replacement.
   */
  project: number | string;
  /** Flag key the SDKs evaluate. Changing it renames the flag in place. */
  key: string;
  /** Description of the flag, shown in PostHog. */
  description?: string;
  /**
   * Whether the flag is on.
   *
   * @default true
   */
  active?: boolean;
  /**
   * Release conditions. The flag is on for a user who matches any group.
   * Ignored when {@link filters} is set.
   *
   * @default [{ rolloutPercentage: 100 }] (everyone)
   */
  conditions?: FeatureFlagCondition[];
  /** Variants, for a multivariate flag. Ignored when {@link filters} is set. */
  variants?: FeatureFlagVariant[];
  /**
   * JSON payloads keyed by variant key (or `"true"` for a boolean flag).
   * Ignored when {@link filters} is set.
   */
  payloads?: Record<string, unknown>;
  /**
   * Raw PostHog targeting configuration, for anything {@link conditions},
   * {@link variants} and {@link payloads} don't cover (group flags,
   * early-access enrollment). Takes precedence over them.
   */
  filters?: Flags.FeatureFlagFiltersSchema;
  /** Tags on the flag. */
  tags?: string[];
  /** Keep a user's value across the anonymous-to-identified transition. */
  ensureExperienceContinuity?: boolean;
  /**
   * Where the flag evaluates: server SDKs, client SDKs, or both.
   *
   * @default "all"
   */
  evaluationRuntime?: "server" | "client" | "all";
  /** Deliver a payload as remote config rather than gate a feature. */
  isRemoteConfiguration?: boolean;
}

export interface FeatureFlagAttributes {
  /** Flag ID. */
  id: number;
  /** ID of the project the flag belongs to. */
  project: string;
  /** Flag key. */
  key: string;
  /** Description of the flag. */
  description: string;
  /** Whether the flag is on. */
  active: boolean;
  /** Targeting configuration as PostHog stores it. */
  filters: Record<string, unknown>;
  /** When the flag was created (ISO 8601). */
  createdAt: string | undefined;
}

export type FeatureFlag = Resource<
  "PostHog.FeatureFlag",
  FeatureFlagProps,
  FeatureFlagAttributes,
  never,
  Providers,
  FeatureFlagLookup
>;

/** Props for {@link FeatureFlag.lookup}: find a flag by key. */
export interface FeatureFlagLookup {
  /** ID of the project the flag belongs to. */
  project: number | string;
  /** Flag key. */
  key: string;
}

/** PostHog returned a flag without its id. */
export class FeatureFlagUnexpectedResponse extends Data.TaggedError(
  "FeatureFlagUnexpectedResponse",
)<{ readonly message: string }> {}

/**
 * A PostHog feature flag: a boolean or multivariate switch SDKs evaluate
 * per user, with release conditions, rollout percentages and payloads.
 *
 * Deleting the resource soft-deletes the flag, as the PostHog UI does. A
 * later deploy with the same key restores it.
 * @see https://posthog.com/docs/api/feature-flags
 *
 * ### Boolean flags
 * **Example:** Flag on for everyone
 * ```typescript
 * yield* PostHog.FeatureFlag("NewCheckout", {
 *   project: project.id,
 *   key: "new-checkout",
 * });
 * ```
 *
 * **Example:** Gradual rollout to 20% of users
 * ```typescript
 * yield* PostHog.FeatureFlag("NewCheckout", {
 *   project: project.id,
 *   key: "new-checkout",
 *   conditions: [{ rolloutPercentage: 20 }],
 * });
 * ```
 *
 * **Example:** On for internal users only
 * ```typescript
 * yield* PostHog.FeatureFlag("Beta", {
 *   project: project.id,
 *   key: "beta",
 *   conditions: [
 *     {
 *       properties: [
 *         { key: "email", type: "person", operator: "icontains", value: "@example.com" },
 *       ],
 *       rolloutPercentage: 100,
 *     },
 *   ],
 * });
 * ```
 *
 * ### Multivariate flags
 * **Example:** A/B variants with payloads
 * ```typescript
 * yield* PostHog.FeatureFlag("Pricing", {
 *   project: project.id,
 *   key: "pricing-page",
 *   variants: [
 *     { key: "control", rolloutPercentage: 50 },
 *     { key: "annual-first", rolloutPercentage: 50 },
 *   ],
 *   payloads: { "annual-first": { discount: 20 } },
 * });
 * ```
 *
 * ### Looking up an existing flag
 * **Example:** Reference a flag managed in the PostHog UI
 * ```typescript
 * const flag = PostHog.FeatureFlag.lookup({ project: 12345, key: "legacy-flag" });
 * ```
 *
 * @resource
 * @product Feature Flag
 */
export const FeatureFlag = Resource<FeatureFlag>("PostHog.FeatureFlag");

/** Build PostHog's `filters` object from the friendly props. */
export const toFilters = (props: FeatureFlagProps): Flags.FeatureFlagFiltersSchema => {
  if (props.filters) return props.filters;
  const conditions = props.conditions ?? [{ rolloutPercentage: 100 }];
  return {
    groups: conditions.map((condition) => ({
      properties: condition.properties ?? [],
      rollout_percentage: condition.rolloutPercentage ?? 100,
      ...(condition.variant !== undefined ? { variant: condition.variant } : {}),
      ...(condition.description !== undefined ? { description: condition.description } : {}),
    })),
    ...(props.variants
      ? {
          multivariate: {
            variants: props.variants.map((variant) => ({
              key: variant.key,
              ...(variant.name !== undefined ? { name: variant.name } : {}),
              rollout_percentage: variant.rolloutPercentage,
            })),
          },
        }
      : {}),
    ...(props.payloads
      ? {
          payloads: Object.fromEntries(
            Object.entries(props.payloads).map(([variant, payload]) => [
              variant,
              typeof payload === "string" ? payload : JSON.stringify(payload),
            ]),
          ),
        }
      : {}),
  };
};

/**
 * Whether every value set in `desired` is present in `observed`. PostHog
 * fills in defaults (`variant: null`, `payloads: {}`, `aggregation_group_type_index`)
 * when it stores filters, so a deep equality check would see drift on
 * every deploy.
 */
export const isSubset = (desired: unknown, observed: unknown): boolean => {
  if (Array.isArray(desired)) {
    return (
      Array.isArray(observed) &&
      desired.length === observed.length &&
      desired.every((item, index) => isSubset(item, observed[index]))
    );
  }
  if (desired !== null && typeof desired === "object") {
    if (observed === null || typeof observed !== "object" || Array.isArray(observed)) {
      return false;
    }
    return Object.entries(desired).every(
      ([key, value]) =>
        value === undefined || isSubset(value, (observed as Record<string, unknown>)[key]),
    );
  }
  return desired === observed;
};

const sameTags = (desired: string[] | undefined, observed: unknown) =>
  desired === undefined ||
  (Array.isArray(observed) &&
    [...desired].sort().join("\u0000") === observed.map(String).sort().join("\u0000"));

const toAttrs = Effect.fn(function* (project: string, flag: Flags.FeatureFlagOutput) {
  if (flag.id === undefined || flag.key === undefined) {
    return yield* new FeatureFlagUnexpectedResponse({
      message: `PostHog returned a feature flag without an id or key in project ${project}`,
    });
  }
  return {
    id: flag.id,
    project,
    key: flag.key,
    description: flag.name ?? "",
    active: flag.active ?? false,
    filters: (flag.filters ?? {}) as Record<string, unknown>,
    createdAt: flag.created_at,
  } satisfies FeatureFlagAttributes;
});

export const FeatureFlagProvider = () =>
  Provider.effect(
    FeatureFlag,
    Effect.gen(function* () {
      const create = yield* Flags.createFeatureFlag;
      const get = yield* Flags.getFeatureFlag;
      const list = yield* Flags.listFeatureFlags;
      const patch = yield* Flags.updateFeatureFlagsPartial;

      const getById = (project: string, id: number) =>
        get({ project_id: project, id }).pipe(
          Effect.map((flag) => (flag.deleted ? undefined : flag)),
          Effect.catchTag("NotFound", () => Effect.undefined),
        );

      // Keys are unique per project. `deleted: true` finds a soft-deleted
      // flag holding the key, which has to be restored rather than recreated.
      const findByKey = (project: string, key: string, deleted = false) =>
        list({ project_id: project, key, deleted }).pipe(
          Effect.map((page) =>
            page.results?.find((flag) => flag.key === key && Boolean(flag.deleted) === deleted),
          ),
        );

      /** The fields reconcile sends, in the API's shape. */
      const desiredBody = (props: FeatureFlagProps) => ({
        key: props.key,
        name: props.description ?? "",
        active: props.active ?? true,
        filters: toFilters(props),
        ...(props.tags !== undefined ? { tags: props.tags } : {}),
        ...(props.ensureExperienceContinuity !== undefined
          ? { ensure_experience_continuity: props.ensureExperienceContinuity }
          : {}),
        ...(props.evaluationRuntime !== undefined
          ? { evaluation_runtime: props.evaluationRuntime }
          : {}),
        ...(props.isRemoteConfiguration !== undefined
          ? { is_remote_configuration: props.isRemoteConfiguration }
          : {}),
      });

      const inSync = (props: FeatureFlagProps, flag: Flags.FeatureFlagOutput) => {
        const body = desiredBody(props);
        return (
          flag.key === body.key &&
          (flag.name ?? "") === body.name &&
          flag.active === body.active &&
          isSubset(body.filters, flag.filters) &&
          sameTags(props.tags, flag.tags) &&
          (props.ensureExperienceContinuity === undefined ||
            Boolean(flag.ensure_experience_continuity) === props.ensureExperienceContinuity) &&
          (props.evaluationRuntime === undefined ||
            flag.evaluation_runtime === props.evaluationRuntime) &&
          (props.isRemoteConfiguration === undefined ||
            Boolean(flag.is_remote_configuration) === props.isRemoteConfiguration)
        );
      };

      return {
        stables: ["id", "project"],
        diff: Effect.fn(function* ({ news, output }) {
          if (!isResolved(news)) return undefined;
          if (output && String(news.project) !== output.project) {
            return { action: "replace" } as const;
          }
          return undefined;
        }),
        read: Effect.fn(function* ({ olds, output, previous }) {
          if (output) {
            const flag = yield* getById(output.project, output.id);
            return flag ? yield* toAttrs(output.project, flag) : undefined;
          }
          if (!olds) return undefined;
          const project = String(olds.project);
          const flag = yield* findByKey(project, olds.key);
          if (!flag) return undefined;
          return unownedUnlessPrevious(yield* toAttrs(project, flag), previous, "id");
        }),
        reconcile: Effect.fn(function* ({ news, output }) {
          const project = String(news.project);
          const body = desiredBody(news);

          // Observe — by id in state, then by key (a lost state write).
          let flag =
            (output && output.project === project
              ? yield* getById(project, output.id)
              : undefined) ?? (yield* findByKey(project, news.key));

          // Ensure — restore a soft-deleted flag holding the key (PostHog
          // refuses to create over it), or create a new one.
          if (!flag) {
            const deleted = yield* findByKey(project, news.key, true);
            if (deleted?.id !== undefined) {
              flag = yield* patch({
                project_id: project,
                id: deleted.id,
                deleted: false,
                ...body,
              } as Flags.UpdateFeatureFlagsPartialRequest);
            } else {
              flag = yield* create({ project_id: project, ...body });
            }
          }

          // Sync — PATCH the whole desired body when anything differs.
          if (!inSync(news, flag)) {
            const current = yield* toAttrs(project, flag);
            flag = yield* patch({ project_id: project, id: current.id, ...body });
          }

          return yield* toAttrs(project, flag);
        }),
        delete: Effect.fn(function* ({ output }) {
          // PostHog forbids hard deletes of flags: soft-delete like the UI.
          yield* patch({
            project_id: output.project,
            id: output.id,
            deleted: true,
          } as Flags.UpdateFeatureFlagsPartialRequest).pipe(
            Effect.catchTag("NotFound", () => Effect.void),
          );
        }),
        lookup: Effect.fn(function* ({ project, key }) {
          const flag = yield* findByKey(String(project), key);
          return flag ? yield* toAttrs(String(project), flag) : undefined;
        }),
      };
    }),
  );
