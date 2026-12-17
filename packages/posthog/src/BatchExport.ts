import * as Batch from "@distilled.cloud/posthog/batch_exports";
import { unownedUnlessPrevious } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import {
  findOnly,
  dropsNestedValue,
  isSubset,
  makeDigestValues,
  matchesWithSecrets,
  nameOrPhysical,
  revealValues,
  type ValueDigests,
} from "./internal.ts";
import type { Providers } from "./Providers.ts";

/**
 * Where the export writes, e.g. `{ type: "AwsS3", integration_id, config: { bucket_name, ... } }`.
 * The credentials belong in the integration, or in
 * {@link BatchExportProps.credentials}; never in `config`, which is kept in
 * Alchemy state as it is.
 */
export type BatchExportDestination = Batch.BatchExportDestinationRequest;

/** How often the export runs. */
export type BatchExportInterval = Batch.BatchExportIntervalEnum;

export interface BatchExportProps {
  /**
   * ID of the project the export belongs to, e.g. `project.id`. Changing
   * it triggers a replacement.
   */
  project: number | string;
  /**
   * Export name.
   *
   * @default ${stack}-${id}-${stage}-${suffix}
   */
  name?: string;
  /** Destination type and its configuration. */
  destination: BatchExportDestination;
  /**
   * Write-only credentials sent in the destination's `config`, for a
   * destination that takes them inline rather than from an integration,
   * e.g. `{ aws_secret_access_key: Redacted.make(key) }`.
   *
   * They are `Redacted` because props are kept in Alchemy state, and only
   * `Redacted` values are encrypted there when the state store has
   * `StateEncryption`. The provider reveals them only to build the request.
   * PostHog never returns them, so the provider re-sends the destination
   * only when one changes, which it tells from
   * {@link BatchExportAttributes.destinationDigests}.
   */
  credentials?: Record<string, Redacted.Redacted<string>>;
  /** How often the export runs, e.g. `hour` or `day`. */
  interval: BatchExportInterval;
  /**
   * What the export copies. `hogql` exports the result of {@link hogqlQuery}.
   *
   * @default "events"
   */
  model?: Batch.BatchExportModelEnum;
  /** HogQL query for `model: "hogql"`. */
  hogqlQuery?: string;
  /** Event filters, in the shape of an insight's `properties`. */
  filters?: unknown;
  /**
   * Pause the export.
   *
   * @default false
   */
  paused?: boolean;
  /** Timezone a daily or weekly export's boundaries follow. */
  timezone?: string;
  /** Day of the week a weekly export runs, 0 (Sunday) to 6. */
  offsetDay?: number;
  /** Hour of the day a daily or weekly export runs, 0 to 23. */
  offsetHour?: number;
}

export interface BatchExportAttributes {
  /** Export ID (a UUID). */
  id: string;
  /** ID of the project the export belongs to. */
  project: string;
  /** Export name. */
  name: string;
  /** Destination type, e.g. `S3` or `BigQuery`. */
  destinationType: string | undefined;
  /** Whether the export is paused. */
  paused: boolean;
  /**
   * HMAC-SHA256 of each destination `config` value and credential last
   * sent, keyed by the PostHog API key, so a hidden credential's change
   * shows without keeping it in state.
   */
  destinationDigests: ValueDigests | undefined;
}

export type BatchExport = Resource<
  "PostHog.BatchExport",
  BatchExportProps,
  BatchExportAttributes,
  never,
  Providers
>;

/** PostHog returned an export without its id. */
export class BatchExportUnexpectedResponse extends Data.TaggedError(
  "BatchExportUnexpectedResponse",
)<{ readonly message: string }> {}

/**
 * A PostHog batch export: copies events, persons, sessions or a HogQL
 * query's result to a warehouse or bucket (S3, BigQuery, Snowflake,
 * Postgres, Redshift, Databricks, Azure Blob) on a schedule.
 *
 * PostHog never returns destination credentials, so the provider re-sends
 * the destination only when a credential's value in props changes. Pass
 * inline credentials as `Redacted` in {@link BatchExportProps.credentials}.
 * Deleting the resource deletes the export; data already exported stays.
 * @see https://posthog.com/docs/cdp/batch-exports
 *
 * ### Creating a Batch Export
 * **Example:** Hourly events to S3
 * ```typescript
 * yield* PostHog.BatchExport("EventsToS3", {
 *   project: project.id,
 *   interval: "hour",
 *   destination: {
 *     type: "S3",
 *     integration_id: awsIntegrationId,
 *     config: {
 *       bucket_name: "analytics-exports",
 *       region: "eu-west-1",
 *       prefix: "posthog/events/",
 *       file_format: "Parquet",
 *     },
 *   },
 * });
 * ```
 *
 * @resource
 * @product Data Pipelines
 */
export const BatchExport = Resource<BatchExport>("PostHog.BatchExport");

const toAttrs = Effect.fn(function* (
  project: string,
  exp: Batch.BatchExportOutput,
  destinationDigests: ValueDigests | undefined,
) {
  if (exp.id === undefined) {
    return yield* new BatchExportUnexpectedResponse({
      message: `PostHog returned a batch export without an id in project ${project}`,
    });
  }
  return {
    id: exp.id,
    project,
    name: exp.name ?? "",
    destinationType: exp.destination?.type,
    paused: exp.paused ?? false,
    destinationDigests,
  } satisfies BatchExportAttributes;
});

/**
 * The destination as PostHog takes it: `credentials` merged into `config`,
 * and every `Redacted` value in `config` revealed.
 */
const toDestination = (props: BatchExportProps): BatchExportDestination => {
  const { config, ...rest } = props.destination as unknown as {
    config?: Record<string, unknown>;
  };
  const merged = props.credentials === undefined ? config : { ...config, ...props.credentials };
  return {
    ...rest,
    ...(merged !== undefined ? { config: revealValues(merged) } : {}),
  } as unknown as BatchExportDestination;
};

const configOf = (destination: BatchExportDestination) =>
  (destination as unknown as { config?: Record<string, unknown> }).config;

/** A destination's `integration_id` reads back as `integration`. */
const destinationInSync = (
  desired: BatchExportDestination,
  observed: Batch.BatchExportDestinationOutput | undefined,
  desiredDigests: ValueDigests | undefined,
  previousDigests: ValueDigests | undefined,
) => {
  const { type, integration_id } = desired as unknown as {
    type: string;
    integration_id?: number;
  };
  return (
    observed?.type === type &&
    (integration_id === undefined || observed.integration === integration_id) &&
    matchesWithSecrets(configOf(desired), observed.config, desiredDigests, previousDigests)
  );
};

export const BatchExportProvider = () =>
  Provider.effect(
    BatchExport,
    Effect.gen(function* () {
      const create = yield* Batch.createBatchExport;
      const get = yield* Batch.getBatchExport;
      const list = yield* Batch.listBatchExports;
      const patch = yield* Batch.updateBatchExportsPartial;
      const del = yield* Batch.batchExportsDestroy;
      const digestValues = yield* makeDigestValues;

      const getById = (project: string, id: string) =>
        get({ project_id: project, id }).pipe(Effect.catchTag("NotFound", () => Effect.undefined));

      // Names are not unique: only an unambiguous match is adopted.
      const findByName = (project: string, name: string) =>
        findOnly(
          (paging) => list({ project_id: project, ...paging }),
          (exp) => exp.name === name,
        );

      /** Fields compared as a subset of what PostHog stores. */
      const desiredBody = (name: string, props: BatchExportProps) => ({
        name,
        interval: props.interval,
        model: props.model ?? "events",
        paused: props.paused ?? false,
        ...(props.hogqlQuery !== undefined ? { hogql_query: props.hogqlQuery } : {}),
        ...(props.filters !== undefined ? { filters: props.filters } : {}),
        ...(props.timezone !== undefined ? { timezone: props.timezone } : {}),
        ...(props.offsetDay !== undefined ? { offset_day: props.offsetDay } : {}),
        ...(props.offsetHour !== undefined ? { offset_hour: props.offsetHour } : {}),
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
            const exp = yield* getById(output.project, output.id);
            return exp ? yield* toAttrs(output.project, exp, output.destinationDigests) : undefined;
          }
          if (!olds) return undefined;
          const project = String(olds.project);
          const match = yield* findByName(
            project,
            yield* nameOrPhysical(olds.name, id, instanceId),
          );
          if (!match) return undefined;
          // Adopted: nothing records what its hidden credentials hold.
          return unownedUnlessPrevious(yield* toAttrs(project, match, undefined), previous, "id");
        }),
        reconcile: Effect.fn(function* ({ id, instanceId, news, olds, output }) {
          const project = String(news.project);
          const body = desiredBody(yield* nameOrPhysical(news.name, id, instanceId), news);
          const destination = toDestination(news);
          const destinationDigests = yield* digestValues(
            "BatchExport.destination.config",
            configOf(destination),
          );

          // Observe — by id in state, then by name (a lost state write).
          let exp =
            (output && output.project === project
              ? yield* getById(project, output.id)
              : undefined) ?? (yield* findByName(project, body.name));

          // Ensure.
          if (!exp) {
            return yield* toAttrs(
              project,
              yield* create({ project_id: project, destination, ...body }),
              destinationDigests,
            );
          }

          // Sync — the destination only when it (or a hidden credential) changed.
          const destinationChanged = !destinationInSync(
            destination,
            exp.destination,
            destinationDigests,
            output?.destinationDigests,
          );
          if (
            destinationChanged ||
            !isSubset(body, exp) ||
            dropsNestedValue(olds && desiredBody(body.name, olds), body)
          ) {
            const current = yield* toAttrs(project, exp, destinationDigests);
            exp = yield* patch({
              project_id: project,
              id: current.id,
              ...body,
              ...(destinationChanged ? { destination } : {}),
            });
          }
          return yield* toAttrs(project, exp, destinationDigests);
        }),
        delete: Effect.fn(function* ({ output }) {
          yield* del({ project_id: output.project, id: output.id }).pipe(
            Effect.catchTag("NotFound", () => Effect.void),
          );
        }),
      };
    }),
  );
