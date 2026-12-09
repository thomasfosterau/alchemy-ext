import * as Org from "@distilled.cloud/posthog/organizations";
import { unownedUnlessPrevious } from "alchemy/AdoptPolicy";
import { deepEqual, isResolved } from "alchemy/Diff";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import type { Providers } from "./Providers.ts";

/**
 * Project settings Alchemy manages. A setting left `undefined` is not
 * managed: whatever value PostHog (or someone in the UI) set is kept.
 */
export interface ProjectSettings {
  /** IANA timezone for date filters and reports, e.g. `Europe/London`. */
  timezone?: string;
  /** Short description of the product, used as context by PostHog AI. */
  productDescription?: string;
  /** Drop the IP address from every ingested event. */
  anonymizeIps?: boolean;
  /** URLs of the app, used by the toolbar and heatmaps. */
  appUrls?: string[];
  /** Origins allowed to record replays and heatmaps. Empty allows all. */
  recordingDomains?: string[];
  /** Turn off posthog-js autocapture (clicks, page views). */
  autocaptureOptOut?: boolean;
  /** Capture JavaScript exceptions automatically (error tracking). */
  autocaptureExceptionsOptIn?: boolean;
  /** Capture Core Web Vitals automatically. */
  autocaptureWebVitalsOptIn?: boolean;
  /** Record session replays. */
  sessionRecordingOptIn?: boolean;
  /** Record console logs with session replays. */
  captureConsoleLogOptIn?: boolean;
  /** Record network timing with session replays. */
  capturePerformanceOptIn?: boolean;
  /** Record heatmaps. */
  heatmapsOptIn?: boolean;
  /** Show surveys with posthog-js. */
  surveysOptIn?: boolean;
  /** Element attributes posthog-js uses to name actions, e.g. `["data-attr"]`. */
  dataAttributes?: string[];
  /** Labels on the project. PostHog lowercases them. */
  tags?: string[];
}

export interface ProjectProps extends ProjectSettings {
  /**
   * ID of the organization that owns the project. Changing it triggers a
   * replacement.
   *
   * @default "@current", the API key's current organization
   */
  organization?: string;
  /**
   * Project name, unique within the organization.
   *
   * @default ${stack}-${id}-${stage}-${suffix}
   */
  name?: string;
}

export interface ProjectAttributes {
  /** Project ID: the `project_id` in API paths and feature flag calls. */
  id: number;
  /** Project UUID. */
  uuid: string;
  /** Project name. */
  name: string;
  /** ID of the organization that owns the project. */
  organization: string;
  /**
   * Project API key (`phc_...`). It is public: client SDKs send events and
   * evaluate flags with it.
   */
  apiToken: string;
  /** Ingestion host for SDKs, e.g. `https://us.i.posthog.com`. */
  apiHost: string;
  /** IANA timezone of the project. */
  timezone: string | undefined;
}

export type Project = Resource<
  "PostHog.Project",
  ProjectProps,
  ProjectAttributes,
  never,
  Providers,
  ProjectLookup
>;

/**
 * Props for {@link Project.lookup}: find a project this stack doesn't
 * manage, by id or by name.
 */
export type ProjectLookup =
  | { organization?: string; id: number }
  | { organization?: string; name: string };

/** PostHog returned a project without a field the provider needs. */
export class ProjectUnexpectedResponse extends Data.TaggedError("ProjectUnexpectedResponse")<{
  readonly message: string;
}> {}

/**
 * A PostHog project: one product's events, persons, feature flags,
 * replays and dashboards. Its `apiToken` is the public key client SDKs use.
 *
 * Creating projects needs a plan that allows more than one project.
 * Deleting a project deletes all of its data; PostHog runs the delete in
 * the background.
 * @see https://posthog.com/docs/api/projects
 *
 * ### Creating a Project
 * **Example:** Project with a generated name
 * ```typescript
 * const project = yield* PostHog.Project("App");
 * ```
 *
 * **Example:** EU project that drops IPs and records replays
 * ```typescript
 * const project = yield* PostHog.Project("App", {
 *   name: "My App",
 *   timezone: "Europe/London",
 *   anonymizeIps: true,
 *   sessionRecordingOptIn: true,
 *   recordingDomains: ["https://app.example.com"],
 * });
 * ```
 *
 * ### Using the Project
 * **Example:** Pass the project key to a Worker
 * ```typescript
 * yield* Cloudflare.Worker("Web", {
 *   main: "./src/worker.ts",
 *   vars: {
 *     POSTHOG_KEY: project.apiToken,
 *     POSTHOG_HOST: project.apiHost,
 *   },
 * });
 * ```
 *
 * ### Looking up an existing project
 * **Example:** Reference a project created in the PostHog UI
 * ```typescript
 * const project = PostHog.Project.lookup({ name: "Default project" });
 * ```
 *
 * @resource
 * @product Project
 */
export const Project = Resource<Project>("PostHog.Project");

const CURRENT_ORGANIZATION = "@current";

/** Props and the API field each one maps to. */
const SETTINGS = {
  timezone: "timezone",
  productDescription: "product_description",
  anonymizeIps: "anonymize_ips",
  appUrls: "app_urls",
  recordingDomains: "recording_domains",
  autocaptureOptOut: "autocapture_opt_out",
  autocaptureExceptionsOptIn: "autocapture_exceptions_opt_in",
  autocaptureWebVitalsOptIn: "autocapture_web_vitals_opt_in",
  sessionRecordingOptIn: "session_recording_opt_in",
  captureConsoleLogOptIn: "capture_console_log_opt_in",
  capturePerformanceOptIn: "capture_performance_opt_in",
  heatmapsOptIn: "heatmaps_opt_in",
  surveysOptIn: "surveys_opt_in",
  dataAttributes: "data_attributes",
  tags: "tags",
} as const satisfies Record<keyof ProjectSettings, keyof Org.ProjectBackwardCompat>;

const normalise = (key: keyof ProjectSettings, value: unknown) =>
  // PostHog trims and lowercases tags, so compare them that way.
  key === "tags" && Array.isArray(value)
    ? value.map((tag) => String(tag).trim().toLowerCase()).sort()
    : value;

/** Only the managed settings that differ from what PostHog has. */
const settingsDelta = (desired: ProjectSettings, observed: Org.ProjectBackwardCompat) => {
  const delta: Record<string, unknown> = {};
  for (const [prop, field] of Object.entries(SETTINGS) as [
    keyof ProjectSettings,
    keyof Org.ProjectBackwardCompat,
  ][]) {
    const value = desired[prop];
    if (value === undefined) continue;
    if (!deepEqual(normalise(prop, value), normalise(prop, observed[field]))) {
      delta[field] = value;
    }
  }
  return delta;
};

const reveal = (value: string | Redacted.Redacted<string> | undefined | null) =>
  value == null ? undefined : Redacted.isRedacted(value) ? Redacted.value(value) : value;

const toAttrs = Effect.fn(function* (project: Org.ProjectBackwardCompat) {
  const apiToken = reveal(project.api_token);
  if (project.id === undefined || !project.uuid || !project.organization || !apiToken) {
    return yield* new ProjectUnexpectedResponse({
      message: `PostHog project "${project.name}" is missing its id, uuid, organization or api_token`,
    });
  }
  return {
    id: project.id,
    uuid: project.uuid,
    name: project.name ?? "",
    organization: project.organization,
    apiToken,
    apiHost: project.api_host,
    timezone: project.timezone,
  } satisfies ProjectAttributes;
});

export const ProjectProvider = () =>
  Provider.effect(
    Project,
    Effect.gen(function* () {
      const create = yield* Org.createOrganizationsProject;
      const get = yield* Org.getOrganizationsProject;
      const list = yield* Org.listOrganizationsProjects;
      const update = yield* Org.updateOrganizationsProjectsPartial;
      const del = yield* Org.organizationsProjectsDestroy;

      const desiredName = (id: string, instanceId: string, props: ProjectProps | undefined) =>
        props?.name ? Effect.succeed(props.name) : createPhysicalName({ id, instanceId });

      // A project scheduled for deletion is gone as far as the stack cares.
      const live = (project: Org.ProjectBackwardCompat | undefined) =>
        project && !project.is_pending_deletion ? project : undefined;

      const getById = (organization: string, projectId: number) =>
        get({ organization_id: organization, id: projectId }).pipe(
          Effect.map(live),
          Effect.catchTag("NotFound", () => Effect.undefined),
        );

      // Names are unique per organization (case-insensitive).
      const findByName = Effect.fn(function* (organization: string, name: string) {
        const page = yield* list({ organization_id: organization, search: name, limit: 100 });
        const match = page.results?.find(
          (project) => project.name?.toLowerCase() === name.toLowerCase(),
        );
        return match?.id === undefined ? undefined : yield* getById(organization, match.id);
      });

      return {
        stables: ["id", "uuid", "organization", "apiToken"],
        diff: Effect.fn(function* ({ news, output }) {
          if (!isResolved(news)) return undefined;
          const organization = news.organization ?? CURRENT_ORGANIZATION;
          if (
            output &&
            organization !== CURRENT_ORGANIZATION &&
            organization !== output.organization
          ) {
            return { action: "replace" } as const;
          }
          return undefined;
        }),
        read: Effect.fn(function* ({ id, instanceId, olds, output, previous }) {
          if (output) {
            const project = yield* getById(output.organization, output.id);
            return project ? yield* toAttrs(project) : undefined;
          }
          const organization = olds?.organization ?? CURRENT_ORGANIZATION;
          const project = yield* findByName(organization, yield* desiredName(id, instanceId, olds));
          if (!project) return undefined;
          // Projects can't carry an ownership marker without showing it to
          // users, so a project found by name is someone else's.
          return unownedUnlessPrevious(yield* toAttrs(project), previous, "id");
        }),
        reconcile: Effect.fn(function* ({ id, instanceId, news, output }) {
          const organization = news.organization ?? CURRENT_ORGANIZATION;
          const name = yield* desiredName(id, instanceId, news);

          // Observe — by id in state, then by name (a create whose state
          // write was lost).
          let project =
            (output ? yield* getById(output.organization, output.id) : undefined) ??
            (yield* findByName(organization, name));

          // Ensure — create with the desired settings in one call.
          if (!project) {
            project = yield* create({
              organization_id: organization,
              name,
              ...settingsDelta(news, {} as Org.ProjectBackwardCompat),
            });
          }

          // Sync — name and managed settings, via PATCH.
          const observed = yield* toAttrs(project);
          const delta = settingsDelta(news, project);
          if (project.name !== name) delta.name = name;
          if (Object.keys(delta).length === 0) return observed;
          return yield* toAttrs(
            yield* update({ organization_id: observed.organization, id: observed.id, ...delta }),
          );
        }),
        delete: Effect.fn(function* ({ output }) {
          yield* del({ organization_id: output.organization, id: output.id }).pipe(
            Effect.catchTag("NotFound", () => Effect.void),
          );
        }),
        lookup: Effect.fn(function* (props) {
          const organization = props.organization ?? CURRENT_ORGANIZATION;
          const project =
            "id" in props
              ? yield* getById(organization, props.id)
              : yield* findByName(organization, props.name);
          return project ? yield* toAttrs(project) : undefined;
        }),
      };
    }),
  );
