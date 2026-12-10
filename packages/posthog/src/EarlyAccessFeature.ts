import * as EAF from "@distilled.cloud/posthog/early_access_feature";
import { unownedUnlessPrevious } from "alchemy/AdoptPolicy";
import { deepEqual, isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import { findOnly, nameOrPhysical } from "./internal.ts";
import type { Providers } from "./Providers.ts";

/** Release stage of an early access feature. `beta` features show in the opt-in UI. */
export type EarlyAccessFeatureStage = EAF.EarlyAccessFeatureStageEnum;

export interface EarlyAccessFeatureProps {
  /**
   * ID of the project the feature belongs to, e.g. `project.id`. Changing
   * it triggers a replacement.
   */
  project: number | string;
  /**
   * Feature name, shown to users in the opt-in UI.
   *
   * @default ${stack}-${id}-${stage}-${suffix}
   */
  name?: string;
  /** Description shown to users. */
  description?: string;
  /**
   * Release stage. Users can opt in while it is `concept`, `alpha` or
   * `beta`.
   *
   * @default "draft"
   */
  stage?: EarlyAccessFeatureStage;
  /** Link to the feature's documentation. */
  documentationUrl?: string;
  /**
   * ID of the feature flag users opt into, e.g. `flag.id`. Left out,
   * PostHog creates a flag. Changing it triggers a replacement.
   */
  featureFlag?: number;
  /** JSON payload for the feature. */
  payload?: Record<string, unknown>;
}

export interface EarlyAccessFeatureAttributes {
  /** Feature ID (a UUID). */
  id: string;
  /** ID of the project the feature belongs to. */
  project: string;
  /** Feature name. */
  name: string;
  /** Release stage. */
  stage: string | undefined;
  /** ID of the feature flag users opt into. */
  featureFlagId: number | undefined;
  /** Key of the feature flag users opt into. */
  featureFlagKey: string | undefined;
}

export type EarlyAccessFeature = Resource<
  "PostHog.EarlyAccessFeature",
  EarlyAccessFeatureProps,
  EarlyAccessFeatureAttributes,
  never,
  Providers
>;

/** PostHog returned a feature without its id. */
export class EarlyAccessFeatureUnexpectedResponse extends Data.TaggedError(
  "EarlyAccessFeatureUnexpectedResponse",
)<{ readonly message: string }> {}

/**
 * A PostHog early access feature: a feature users can opt into from your
 * app, backed by a feature flag their opt-in turns on.
 *
 * Deleting the resource deletes the feature.
 * @see https://posthog.com/docs/feature-flags/early-access-feature-management
 *
 * ### Creating an Early Access Feature
 * **Example:** A beta users can join
 * ```typescript
 * const flag = yield* PostHog.FeatureFlag("NewEditor", {
 *   project: project.id,
 *   key: "new-editor",
 *   conditions: [{ rolloutPercentage: 0 }],
 * });
 * yield* PostHog.EarlyAccessFeature("NewEditor", {
 *   project: project.id,
 *   name: "New editor",
 *   description: "A faster editor with live collaboration.",
 *   stage: "beta",
 *   featureFlag: flag.id,
 * });
 * ```
 *
 * @resource
 * @product Feature Flags
 */
export const EarlyAccessFeature = Resource<EarlyAccessFeature>("PostHog.EarlyAccessFeature");

type Observed = EAF.EarlyAccessFeature2 | EAF.EarlyAccessFeatureSerializerCreateOnlyOutput;

const toAttrs = Effect.fn(function* (project: string, feature: Observed) {
  if (feature.id === undefined) {
    return yield* new EarlyAccessFeatureUnexpectedResponse({
      message: `PostHog returned an early access feature without an id in project ${project}`,
    });
  }
  return {
    id: feature.id,
    project,
    name: feature.name ?? "",
    stage: feature.stage,
    featureFlagId: feature.feature_flag?.id,
    featureFlagKey: feature.feature_flag?.key,
  } satisfies EarlyAccessFeatureAttributes;
});

export const EarlyAccessFeatureProvider = () =>
  Provider.effect(
    EarlyAccessFeature,
    Effect.gen(function* () {
      const create = yield* EAF.createEarlyAccessFeature;
      const get = yield* EAF.getEarlyAccessFeature;
      const list = yield* EAF.listEarlyAccessFeature;
      const patch = yield* EAF.updateEarlyAccessFeaturePartial;
      const del = yield* EAF.earlyAccessFeatureDestroy;

      const getById = (project: string, id: string) =>
        get({ project_id: project, id }).pipe(Effect.catchTag("NotFound", () => Effect.undefined));

      // Names are not unique: only an unambiguous match is adopted.
      const findByName = (project: string, name: string) =>
        findOnly(
          (paging) => list({ project_id: project, search: name, ...paging }),
          (feature) => feature.name === name,
        );

      const desiredBody = (name: string, props: EarlyAccessFeatureProps) => ({
        name,
        description: props.description ?? "",
        stage: props.stage ?? "draft",
        ...(props.documentationUrl !== undefined
          ? { documentation_url: props.documentationUrl }
          : {}),
        ...(props.payload !== undefined ? { payload: props.payload } : {}),
      });

      const inSync = (body: ReturnType<typeof desiredBody>, feature: Observed) =>
        feature.name === body.name &&
        (feature.description ?? "") === body.description &&
        feature.stage === body.stage &&
        (body.documentation_url === undefined ||
          feature.documentation_url === body.documentation_url) &&
        (body.payload === undefined || deepEqual(body.payload, feature.payload ?? {}));

      return {
        stables: ["id", "project", "featureFlagId", "featureFlagKey"],
        diff: Effect.fn(function* ({ news, output }) {
          if (!isResolved(news) || !output) return undefined;
          if (
            String(news.project) !== output.project ||
            (news.featureFlag !== undefined && news.featureFlag !== output.featureFlagId)
          ) {
            return { action: "replace" } as const;
          }
          return undefined;
        }),
        read: Effect.fn(function* ({ id, instanceId, olds, output, previous }) {
          if (output) {
            const feature = yield* getById(output.project, output.id);
            return feature ? yield* toAttrs(output.project, feature) : undefined;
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
        reconcile: Effect.fn(function* ({ id, instanceId, news, output }) {
          const project = String(news.project);
          const body = desiredBody(yield* nameOrPhysical(news.name, id, instanceId), news);

          // Observe — by id in state, then by name (a lost state write).
          let feature: Observed | undefined =
            (output && output.project === project
              ? yield* getById(project, output.id)
              : undefined) ?? (yield* findByName(project, body.name));

          // Ensure.
          if (!feature) {
            feature = yield* create({
              project_id: project,
              ...body,
              ...(news.featureFlag !== undefined ? { feature_flag_id: news.featureFlag } : {}),
            });
          }

          // Sync. The partial update request doesn't declare `payload`, but
          // the API applies it.
          if (!inSync(body, feature)) {
            const current = yield* toAttrs(project, feature);
            feature = yield* patch({
              project_id: project,
              id: current.id,
              ...body,
            } as EAF.UpdateEarlyAccessFeaturePartialRequest);
          }
          return yield* toAttrs(project, feature);
        }),
        delete: Effect.fn(function* ({ output }) {
          yield* del({ project_id: output.project, id: output.id }).pipe(
            Effect.catchTag("NotFound", () => Effect.void),
          );
        }),
      };
    }),
  );
