import * as Batch from "@distilled.cloud/posthog/batch_exports";
import { unownedUnlessPrevious } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import { findOnly, isSubset, matchesWithSecrets, nameOrPhysical } from "./internal.ts";
import type { Providers } from "./Providers.ts";

/**
 * Where the export writes, e.g. `{ type: "S3", config: { bucket_name, ... } }`.
 * Credentials in `config` are write-only: PostHog never returns them.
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
 * the destination only when a credential's value in props changes.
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

const toAttrs = Effect.fn(function* (project: string, exp: Batch.BatchExportOutput) {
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
  } satisfies BatchExportAttributes;
});

/** A destination's `integration_id` reads back as `integration`. */
const destinationInSync = (
  desired: BatchExportDestination,
  observed: Batch.BatchExportDestinationOutput | undefined,
  previous: BatchExportDestination | undefined,
) => {
  const { type, config, ...rest } = desired as unknown as {
    type: string;
    config: Record<string, unknown>;
    integration_id?: number;
  };
  return (
    observed?.type === type &&
    (rest.integration_id === undefined || observed.integration === rest.integration_id) &&
    matchesWithSecrets(
      config,
      observed.config,
      (previous as { config?: Record<string, unknown> } | undefined)?.config,
    )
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
            return exp ? yield* toAttrs(output.project, exp) : undefined;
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
          let exp =
            (output && output.project === project
              ? yield* getById(project, output.id)
              : undefined) ?? (yield* findByName(project, body.name));

          // Ensure.
          if (!exp) {
            return yield* toAttrs(
              project,
              yield* create({ project_id: project, destination: news.destination, ...body }),
            );
          }

          // Sync — the destination only when it (or a hidden credential) changed.
          const destinationChanged = !destinationInSync(
            news.destination,
            exp.destination,
            olds?.destination,
          );
          if (destinationChanged || !isSubset(body, exp)) {
            const current = yield* toAttrs(project, exp);
            exp = yield* patch({
              project_id: project,
              id: current.id,
              ...body,
              ...(destinationChanged ? { destination: news.destination } : {}),
            });
          }
          return yield* toAttrs(project, exp);
        }),
        delete: Effect.fn(function* ({ output }) {
          yield* del({ project_id: output.project, id: output.id }).pipe(
            Effect.catchTag("NotFound", () => Effect.void),
          );
        }),
      };
    }),
  );
