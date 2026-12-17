import * as Experiments from "@distilled.cloud/posthog/experiments";
import { unownedUnlessPrevious } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import { dropsNestedValue, findFirst, isSubset, sameTags } from "./internal.ts";
import type { Providers } from "./Providers.ts";

/** A metric an experiment measures: a mean, funnel, ratio or retention metric. */
export type ExperimentMetric = Experiments.ExperimentApiMetric;

/** Which events count as exposure to the experiment. */
export type ExperimentExposureCriteria = Experiments.ExperimentApiExposureCriteria;

/** A variant of the experiment's feature flag. */
export interface ExperimentVariant {
  /** Variant key. The first variant is the control, usually `control`. */
  key: string;
  /** Human-readable name. */
  name?: string;
  /** Share of exposed users who get this variant. Variants must add up to 100. */
  rolloutPercentage: number;
}

export interface ExperimentProps {
  /**
   * ID of the project the experiment belongs to, e.g. `project.id`.
   * Changing it triggers a replacement.
   */
  project: number | string;
  /** Experiment name. */
  name: string;
  /**
   * Key of the experiment's feature flag. An existing multivariate flag
   * with this key (e.g. a `PostHog.FeatureFlag`) is used as is; otherwise
   * PostHog creates one from {@link variants}. Changing it triggers a
   * replacement.
   */
  featureFlagKey: string;
  /** What the experiment tests and why. */
  description?: string;
  /**
   * Variants of a flag PostHog creates for the experiment. Only used when
   * the experiment is created; change a running experiment's split on the
   * flag.
   *
   * @default control and test, 50% each
   */
  variants?: ExperimentVariant[];
  /** Share of users who enter the experiment, 0 to 100. Only used at creation. */
  rolloutPercentage?: number;
  /** Primary metrics. */
  metrics?: ExperimentMetric[];
  /** Secondary metrics. */
  secondaryMetrics?: ExperimentMetric[];
  /** Which events count as exposure. */
  exposureCriteria?: ExperimentExposureCriteria;
  /** ID of a holdout group to exclude from the experiment. */
  holdout?: number;
  /**
   * `product` for code-driven experiments, `web` for no-code web
   * experiments. Changing it triggers a replacement.
   *
   * @default "product"
   */
  type?: "product" | "web";
  /** Tags on the experiment. */
  tags?: string[];
  /** Archive the experiment, hiding it from the list. */
  archived?: boolean;
}

export interface ExperimentAttributes {
  /** Experiment ID. */
  id: number;
  /** ID of the project the experiment belongs to. */
  project: string;
  /** Experiment name. */
  name: string;
  /** Key of the experiment's feature flag. */
  featureFlagKey: string;
  /** ID of the experiment's feature flag. */
  featureFlagId: number | undefined;
  /** `draft`, `running`, `paused`, `exposure_frozen` or `stopped`. */
  status: string | undefined;
  /** When the experiment was launched (ISO 8601), or `undefined` for a draft. */
  startDate: string | undefined;
}

export type Experiment = Resource<
  "PostHog.Experiment",
  ExperimentProps,
  ExperimentAttributes,
  never,
  Providers,
  ExperimentLookup
>;

/** Props for {@link Experiment.lookup}: find an experiment by id or by flag key. */
export type ExperimentLookup =
  | { project: number | string; id: number }
  | { project: number | string; featureFlagKey: string };

/** PostHog returned an experiment without its id. */
export class ExperimentUnexpectedResponse extends Data.TaggedError("ExperimentUnexpectedResponse")<{
  readonly message: string;
}> {}

/**
 * A PostHog experiment: an A/B test on a multivariate feature flag, with
 * the metrics that decide the winner.
 *
 * The resource creates the experiment as a draft. Launch, pause and end it
 * in PostHog: those are decisions about live traffic, not configuration.
 * A flag has at most one experiment, so the provider adopts an experiment
 * by its flag key. Deleting the resource soft-deletes the experiment, as
 * the PostHog UI does; its flag stays.
 * @see https://posthog.com/docs/experiments
 *
 * ### Creating an Experiment
 * **Example:** Test a new checkout on sign-up conversion
 * ```typescript
 * yield* PostHog.Experiment("Checkout", {
 *   project: project.id,
 *   name: "New checkout",
 *   featureFlagKey: "new-checkout-experiment",
 *   metrics: [
 *     {
 *       kind: "ExperimentMetric",
 *       metric_type: "funnel",
 *       series: [
 *         { kind: "EventsNode", event: "checkout_started" },
 *         { kind: "EventsNode", event: "purchase_completed" },
 *       ],
 *     },
 *   ],
 * });
 * ```
 *
 * **Example:** Run on a flag the stack manages
 * ```typescript
 * const flag = yield* PostHog.FeatureFlag("Pricing", {
 *   project: project.id,
 *   key: "pricing-test",
 *   variants: [
 *     { key: "control", rolloutPercentage: 50 },
 *     { key: "annual-first", rolloutPercentage: 50 },
 *   ],
 * });
 * yield* PostHog.Experiment("Pricing", {
 *   project: project.id,
 *   name: "Annual-first pricing",
 *   featureFlagKey: flag.key,
 * });
 * ```
 *
 * @resource
 * @product Experiments
 */
export const Experiment = Resource<Experiment>("PostHog.Experiment");

const toAttrs = Effect.fn(function* (project: string, experiment: Experiments.ExperimentOutput) {
  if (experiment.id === undefined || experiment.feature_flag_key === undefined) {
    return yield* new ExperimentUnexpectedResponse({
      message: `PostHog returned an experiment without an id or flag key in project ${project}`,
    });
  }
  return {
    id: experiment.id,
    project,
    name: experiment.name ?? "",
    featureFlagKey: experiment.feature_flag_key,
    featureFlagId: experiment.feature_flag?.id,
    status: experiment.status,
    startDate: experiment.start_date ?? undefined,
  } satisfies ExperimentAttributes;
});

export const ExperimentProvider = () =>
  Provider.effect(
    Experiment,
    Effect.gen(function* () {
      const create = yield* Experiments.createExperiment;
      const get = yield* Experiments.getExperiment;
      const list = yield* Experiments.listExperiments;
      const patch = yield* Experiments.updateExperimentsPartial;

      const getById = (project: string, id: number) =>
        get({ project_id: project, id }).pipe(
          Effect.map((experiment) => (experiment.deleted ? undefined : experiment)),
          Effect.catchTag("NotFound", () => Effect.undefined),
        );

      // A flag has at most one experiment.
      const findByFlagKey = (project: string, key: string) =>
        findFirst(
          (paging) => list({ project_id: project, search: key, ...paging }),
          (experiment) => experiment.feature_flag_key === key && !experiment.deleted,
        ).pipe(
          Effect.flatMap((match) =>
            match?.id === undefined ? Effect.undefined : getById(project, match.id),
          ),
        );

      /** Fields reconcile keeps in sync, in the API's shape. */
      const desiredBody = (props: ExperimentProps) => ({
        name: props.name,
        description: props.description ?? "",
        ...(props.metrics !== undefined ? { metrics: props.metrics } : {}),
        ...(props.secondaryMetrics !== undefined
          ? { metrics_secondary: props.secondaryMetrics }
          : {}),
        ...(props.exposureCriteria !== undefined
          ? { exposure_criteria: props.exposureCriteria }
          : {}),
        ...(props.holdout !== undefined ? { holdout_id: props.holdout } : {}),
        ...(props.tags !== undefined ? { tags: props.tags } : {}),
        ...(props.archived !== undefined ? { archived: props.archived } : {}),
      });

      /** The flag PostHog creates, when no flag holds the key yet. */
      const featureFlag = (props: ExperimentProps): Experiments.ExperimentFeatureFlagInput => ({
        filters: {
          groups: [{ properties: [], rollout_percentage: props.rolloutPercentage ?? 100 }],
          multivariate: {
            variants: (
              props.variants ?? [
                { key: "control", rolloutPercentage: 50 },
                { key: "test", rolloutPercentage: 50 },
              ]
            ).map((variant) => ({
              key: variant.key,
              ...(variant.name !== undefined ? { name: variant.name } : {}),
              rollout_percentage: variant.rolloutPercentage,
            })),
          },
        },
      });

      const inSync = (
        body: ReturnType<typeof desiredBody>,
        experiment: Experiments.ExperimentOutput,
      ) => {
        const { tags, ...rest } = body;
        return isSubset(rest, experiment) && sameTags(tags, experiment.tags);
      };

      return {
        stables: ["id", "project", "featureFlagKey"],
        diff: Effect.fn(function* ({ news, output }) {
          if (!isResolved(news) || !output) return undefined;
          if (
            String(news.project) !== output.project ||
            news.featureFlagKey !== output.featureFlagKey
          ) {
            return { action: "replace" } as const;
          }
          return undefined;
        }),
        read: Effect.fn(function* ({ olds, output, previous }) {
          if (output) {
            const experiment = yield* getById(output.project, output.id);
            return experiment ? yield* toAttrs(output.project, experiment) : undefined;
          }
          if (!olds) return undefined;
          const project = String(olds.project);
          const match = yield* findByFlagKey(project, olds.featureFlagKey);
          if (!match) return undefined;
          return unownedUnlessPrevious(yield* toAttrs(project, match), previous, "id");
        }),
        reconcile: Effect.fn(function* ({ news, olds, output }) {
          const project = String(news.project);
          const body = desiredBody(news);

          // Observe — by id in state, then by flag key (a lost state write).
          let experiment =
            (output && output.project === project
              ? yield* getById(project, output.id)
              : undefined) ?? (yield* findByFlagKey(project, news.featureFlagKey));

          // Ensure — a draft.
          if (!experiment) {
            return yield* toAttrs(
              project,
              yield* create({
                project_id: project,
                feature_flag_key: news.featureFlagKey,
                feature_flag: featureFlag(news),
                type: news.type ?? "product",
                ...body,
              }),
            );
          }

          // Sync — also when a value inside a field was removed since the
          // last deploy.
          if (!inSync(body, experiment) || dropsNestedValue(olds && desiredBody(olds), body)) {
            const current = yield* toAttrs(project, experiment);
            experiment = yield* patch({ project_id: project, id: current.id, ...body });
          }
          return yield* toAttrs(project, experiment);
        }),
        delete: Effect.fn(function* ({ output }) {
          // PostHog has no hard delete for experiments: soft-delete like the UI.
          yield* patch({ project_id: output.project, id: output.id, deleted: true }).pipe(
            Effect.catchTag("NotFound", () => Effect.void),
          );
        }),
        lookup: Effect.fn(function* (props) {
          const project = String(props.project);
          const experiment =
            "id" in props
              ? yield* getById(project, props.id)
              : yield* findByFlagKey(project, props.featureFlagKey);
          return experiment ? yield* toAttrs(project, experiment) : undefined;
        }),
      };
    }),
  );
