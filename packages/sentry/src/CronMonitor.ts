import * as Sentry from "@distilled.cloud/sentry";
import { unownedUnlessPrevious } from "alchemy/AdoptPolicy";
import { deepEqual, isResolved } from "alchemy/Diff";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import type { Providers } from "./Providers.ts";
import { SLUG_MAX_LENGTH } from "./Team.ts";

/** Unit of an interval schedule. */
export type CronMonitorIntervalUnit = "minute" | "hour" | "day" | "week" | "month" | "year";

/**
 * When the job is expected to check in: a crontab expression such as
 * `"0 * * * *"`, or an interval such as `[30, "minute"]`.
 */
export type CronMonitorSchedule = string | readonly [number, CronMonitorIntervalUnit];

export interface CronMonitorProps {
  /**
   * Slug of the organization that owns the monitor. Changing it triggers a
   * replacement.
   */
  organization: string;
  /** Slug of the project the monitor's issues are created in. */
  project: string;
  /**
   * Monitor slug, unique within the organization. SDKs check in with it
   * (`Sentry.captureCheckIn({ monitorSlug })`), so changing it renames the
   * monitor in place and needs your code updated too.
   *
   * @default ${stack}-${id}-${stage}-${suffix}, lowercased
   */
  slug?: string;
  /**
   * Display name of the monitor, used in notifications.
   *
   * @default the slug
   */
  name?: string;
  /** When the job is expected to check in. */
  schedule: CronMonitorSchedule;
  /**
   * Timezone the crontab schedule is evaluated in, as a tz database name.
   *
   * @default "UTC"
   */
  timezone?: string;
  /**
   * Minutes after the expected time before a check-in counts as missed.
   *
   * @default 1
   */
  checkinMargin?: number;
  /**
   * Minutes a check-in can stay in progress before it counts as failed.
   * At most 10080 (7 days).
   *
   * @default 30
   */
  maxRuntime?: number;
  /**
   * Consecutive missed or failed check-ins before an issue is created.
   *
   * @default 1
   */
  failureIssueThreshold?: number;
  /**
   * Consecutive successful check-ins before the issue is resolved.
   *
   * @default 1
   */
  recoveryThreshold?: number;
  /**
   * `disabled` monitors don't accept check-ins and don't count towards
   * the monitor quota.
   *
   * @default "active"
   */
  status?: "active" | "disabled";
  /** Stop the monitor from creating incidents. */
  isMuted?: boolean;
  /**
   * Owner of the monitor's issues, as `team:<id>` or `user:<id>`. `null`
   * removes the owner; `undefined` leaves it as it is.
   */
  owner?: string | null;
}

export interface CronMonitorAttributes {
  /** Monitor ID. */
  id: string;
  /** Monitor slug, unique within the organization. SDKs check in with it. */
  slug: string;
  /** Display name of the monitor. */
  name: string;
  /** Slug of the organization that owns the monitor. */
  organization: string;
  /** Slug of the project the monitor belongs to. */
  project: string;
  /** Status of the monitor. */
  status: string;
  /** Whether incidents are muted. */
  isMuted: boolean;
  /** Schedule the monitor expects check-ins on. */
  schedule: CronMonitorSchedule;
  /** `crontab` or `interval`. */
  scheduleType: string;
  /** Timezone the schedule is evaluated in. */
  timezone: string | null;
  /** Minutes after the expected time before a check-in counts as missed. */
  checkinMargin: number | null;
  /** Minutes a check-in can run before it counts as failed. */
  maxRuntime: number | null;
  /** Consecutive failures before an issue is created. */
  failureIssueThreshold: number | null;
  /** Consecutive successes before the issue is resolved. */
  recoveryThreshold: number | null;
  /** Owner of the monitor, as `team:<id>` or `user:<id>`, or `null`. */
  owner: string | null;
  /** When the monitor was created (ISO 8601). */
  dateCreated: string;
}

export type CronMonitor = Resource<
  "Sentry.CronMonitor",
  CronMonitorProps,
  CronMonitorAttributes,
  never,
  Providers,
  CronMonitorLookup
>;

/**
 * Props for {@link CronMonitor.lookup}: find a monitor this stack doesn't
 * manage.
 */
export interface CronMonitorLookup {
  /** Slug of the organization that owns the monitor. */
  organization: string;
  /** Monitor slug. */
  slug: string;
}

/**
 * A Sentry Cron Monitor: Sentry expects a check-in from a scheduled job and
 * opens an issue when one is missed, fails or runs too long.
 * @see https://docs.sentry.io/product/crons/
 *
 * ### Creating a Cron Monitor
 * **Example:** Nightly job on a crontab schedule
 * ```typescript
 * const monitor = yield* Sentry.CronMonitor("NightlyBackup", {
 *   organization: "acme",
 *   project: project.slug,
 *   schedule: "0 3 * * *",
 *   timezone: "Australia/Sydney",
 *   maxRuntime: 60,
 * });
 * ```
 *
 * **Example:** Job on an interval, tolerant of one missed run
 * ```typescript
 * const monitor = yield* Sentry.CronMonitor("Sync", {
 *   organization: "acme",
 *   project: project.slug,
 *   schedule: [15, "minute"],
 *   failureIssueThreshold: 2,
 * });
 * ```
 *
 * ### Checking in
 * **Example:** Pass the slug to the job
 * ```typescript
 * yield* Cloudflare.Worker("Cron", {
 *   main: "./src/cron.ts",
 *   vars: { SENTRY_MONITOR_SLUG: monitor.slug },
 * });
 * ```
 *
 * @resource
 * @product Crons
 */
export const CronMonitor = Resource<CronMonitor>("Sentry.CronMonitor");

type MonitorResponse = Sentry.GetOrganizationMonitorResponse;

const ownerString = (owner: MonitorResponse["owner"]) =>
  owner ? `${owner.type}:${owner.id}` : null;

const toAttrs = (organization: string, monitor: MonitorResponse): CronMonitorAttributes => ({
  id: monitor.id,
  slug: monitor.slug,
  name: monitor.name,
  organization,
  project: monitor.project.slug,
  status: monitor.status,
  isMuted: monitor.isMuted,
  schedule: monitor.config.schedule as CronMonitorSchedule,
  scheduleType: monitor.config.schedule_type,
  timezone: monitor.config.timezone,
  checkinMargin: monitor.config.checkin_margin,
  maxRuntime: monitor.config.max_runtime,
  failureIssueThreshold: monitor.config.failure_issue_threshold,
  recoveryThreshold: monitor.config.recovery_threshold,
  owner: ownerString(monitor.owner),
  dateCreated: monitor.dateCreated,
});

/** The monitor config Alchemy sends: only what the props set. */
const desiredConfig = (props: CronMonitorProps) => {
  const config: Sentry.CreateOrganizationMonitorRequest["config"] & Record<string, unknown> = {
    schedule_type: typeof props.schedule === "string" ? "crontab" : "interval",
    schedule: props.schedule,
  };
  if (props.timezone !== undefined) config.timezone = props.timezone;
  if (props.checkinMargin !== undefined) config.checkin_margin = props.checkinMargin;
  if (props.maxRuntime !== undefined) config.max_runtime = props.maxRuntime;
  if (props.failureIssueThreshold !== undefined) {
    config.failure_issue_threshold = props.failureIssueThreshold;
  }
  if (props.recoveryThreshold !== undefined) config.recovery_threshold = props.recoveryThreshold;
  return config;
};

const needsUpdate = (
  props: CronMonitorProps,
  slug: string,
  name: string,
  monitor: MonitorResponse,
) => {
  if (monitor.slug !== slug || monitor.name !== name) return true;
  if (monitor.project.slug !== props.project) return true;
  if (props.status !== undefined && monitor.status !== props.status) return true;
  if (props.isMuted !== undefined && monitor.isMuted !== props.isMuted) return true;
  if (props.owner !== undefined && ownerString(monitor.owner) !== props.owner) return true;
  const observed = monitor.config as unknown as Record<string, unknown>;
  return Object.entries(desiredConfig(props)).some(
    ([key, value]) => !deepEqual(value, observed[key]),
  );
};

export const CronMonitorProvider = () =>
  Provider.effect(
    CronMonitor,
    Effect.gen(function* () {
      const create = yield* Sentry.createOrganizationMonitor;
      const get = yield* Sentry.getOrganizationMonitor;
      const update = yield* Sentry.updateOrganizationMonitor;
      const del = yield* Sentry.deleteOrganizationMonitor;

      const desiredSlug = (id: string, instanceId: string, props: CronMonitorProps) =>
        props.slug
          ? Effect.succeed(props.slug)
          : createPhysicalName({ id, instanceId, lowercase: true, maxLength: SLUG_MAX_LENGTH });

      const observe = (organization: string, slug: string) =>
        get({ organization_id_or_slug: organization, monitor_id_or_slug: slug }).pipe(
          Effect.map((monitor) => (monitor.status === "pending_deletion" ? undefined : monitor)),
          Effect.catchTag("NotFound", () => Effect.undefined),
        );

      return {
        stables: ["id", "organization"],
        diff: Effect.fn(function* ({ news, output }) {
          if (!isResolved(news)) return undefined;
          if (output && news.organization !== output.organization) {
            return { action: "replace" } as const;
          }
          return undefined;
        }),
        read: Effect.fn(function* ({ id, instanceId, olds, output, previous }) {
          const organization = output?.organization ?? olds?.organization;
          if (!organization) return undefined;
          const slug = output?.slug ?? (yield* desiredSlug(id, instanceId, olds));
          const monitor = yield* observe(organization, slug);
          if (!monitor) return undefined;
          const attrs = toAttrs(organization, monitor);
          return output ? attrs : unownedUnlessPrevious(attrs, previous, "id");
        }),
        reconcile: Effect.fn(function* ({ id, instanceId, news, output }) {
          const organization = news.organization;
          const slug = yield* desiredSlug(id, instanceId, news);
          const name = news.name ?? slug;
          const body = {
            organization_id_or_slug: organization,
            project: news.project,
            name,
            slug,
            config: desiredConfig(news),
            ...(news.status !== undefined ? { status: news.status } : {}),
            ...(news.isMuted !== undefined ? { is_muted: news.isMuted } : {}),
            ...(news.owner !== undefined ? { owner: news.owner } : {}),
          };

          // Observe — by the slug in state (mid-rename), then the desired slug.
          let monitor =
            (output && output.organization === organization
              ? yield* observe(organization, output.slug)
              : undefined) ?? (yield* observe(organization, slug));

          // Ensure — create it.
          if (!monitor) {
            const created = yield* create(body);
            monitor = yield* get({
              organization_id_or_slug: organization,
              monitor_id_or_slug: created.slug,
            });
          }

          // Sync — the update endpoint wants name, project and config every
          // time, so send the whole desired monitor.
          if (needsUpdate(news, slug, name, monitor)) {
            yield* update({ ...body, monitor_id_or_slug: monitor.slug });
            monitor = yield* get({
              organization_id_or_slug: organization,
              monitor_id_or_slug: slug,
            });
          }

          return toAttrs(organization, monitor);
        }),
        delete: Effect.fn(function* ({ output }) {
          yield* del({
            organization_id_or_slug: output.organization,
            monitor_id_or_slug: output.slug,
          }).pipe(Effect.catchTag("NotFound", () => Effect.void));
        }),
        lookup: Effect.fn(function* ({ organization, slug }) {
          const monitor = yield* observe(organization, slug);
          return monitor ? toAttrs(organization, monitor) : undefined;
        }),
      };
    }),
  );
