import * as Sentry from "@distilled.cloud/sentry";
import { unownedUnlessPrevious } from "alchemy/AdoptPolicy";
import { deepEqual, isResolved } from "alchemy/Diff";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import type { Providers } from "./Providers.ts";
import { SLUG_MAX_LENGTH } from "./Team.ts";

/**
 * Project settings Alchemy manages. A setting left `undefined` is not
 * managed: whatever value Sentry (or someone in the UI) set is kept.
 */
export interface ProjectSettings {
  /**
   * Hours of inactivity after which an issue is auto-resolved. `0`
   * disables auto-resolve.
   */
  resolveAge?: number;
  /** Prefix for the subject of issue alert emails. */
  subjectPrefix?: string;
  /**
   * Origins allowed to send events from browsers, e.g.
   * `["https://example.com", "*.example.com"]`. `["*"]` allows all.
   */
  allowedDomains?: string[];
  /** Strip IP addresses from incoming events. */
  scrubIPAddresses?: boolean;
  /** Enable server-side data scrubbing. */
  dataScrubber?: boolean;
  /** Apply Sentry's default scrubbers as well as {@link sensitiveFields}. */
  dataScrubberDefaults?: boolean;
  /** Extra field names to scrub from events. */
  sensitiveFields?: string[];
  /** Field names that are never scrubbed. */
  safeFields?: string[];
  /** Verify TLS certificates when fetching source files. */
  verifySSL?: boolean;
  /** Environment selected by default in the Sentry UI. */
  defaultEnvironment?: string;
  /** Fetch JavaScript source files that aren't uploaded. */
  scrapeJavaScript?: boolean;
  /** Create releases automatically from events that reference one. */
  enableAutoReleaseCreation?: boolean;
}

export interface ProjectProps extends ProjectSettings {
  /**
   * Slug of the organization that owns the project. Changing it triggers a
   * replacement.
   */
  organization: string;
  /**
   * Slugs of the teams with access to the project. The first team creates
   * it. Alchemy adds and removes team access to match this list.
   */
  teams: [string, ...string[]];
  /**
   * Display name of the project.
   *
   * @default the slug
   */
  name?: string;
  /**
   * Project slug, unique within the organization. Changing it renames the
   * project in place; SDKs keep working because DSNs use the numeric id.
   *
   * @default ${stack}-${id}-${stage}-${suffix}, lowercased
   */
  slug?: string;
  /**
   * Platform of the project, e.g. `javascript-react`, `node`, `python`.
   * Sets the onboarding docs and default grouping.
   */
  platform?: string;
  /**
   * Create Sentry's default alert rule, which notifies on every new issue.
   * Applied on create only.
   *
   * @default true
   */
  defaultRules?: boolean;
}

export interface ProjectAttributes {
  /** Project ID. DSNs and the Sentry SDKs use this numeric id. */
  id: string;
  /** Project slug, unique within the organization. */
  slug: string;
  /** Display name of the project. */
  name: string;
  /** Slug of the organization that owns the project. */
  organization: string;
  /** Platform of the project. */
  platform: string | null;
  /** Slugs of the teams with access to the project. */
  teams: string[];
  /** When the project was created (ISO 8601). */
  dateCreated: string;
}

export type Project = Resource<
  "Sentry.Project",
  ProjectProps,
  ProjectAttributes,
  never,
  Providers,
  ProjectLookup
>;

/**
 * Props for {@link Project.lookup}: find a project this stack doesn't manage.
 */
export interface ProjectLookup {
  /** Slug of the organization that owns the project. */
  organization: string;
  /** Project slug. */
  slug: string;
}

/** Sentry returned a project without the team the provider just added. */
export class ProjectTeamNotAttached extends Data.TaggedError("ProjectTeamNotAttached")<{
  readonly project: string;
  readonly team: string;
}> {
  override get message() {
    return `Sentry did not attach team "${this.team}" to project "${this.project}"`;
  }
}

/**
 * A Sentry project: where an application's errors, transactions, replays
 * and logs are sent. Pair it with a {@link ClientKey} to get the DSN.
 *
 * Sentry creates a default client key with every project. Alchemy leaves it
 * alone; declare a `ClientKey` to manage the DSN your app uses.
 * @see https://docs.sentry.io/api/projects/
 *
 * ### Creating a Project
 * **Example:** Project owned by a team
 * ```typescript
 * const team = yield* Sentry.Team("Backend", { organization: "acme" });
 * const project = yield* Sentry.Project("Api", {
 *   organization: "acme",
 *   teams: [team.slug],
 *   platform: "node",
 * });
 * ```
 *
 * **Example:** Project without the default alert rule
 * ```typescript
 * const project = yield* Sentry.Project("Worker", {
 *   organization: "acme",
 *   teams: ["backend"],
 *   platform: "javascript-cloudflare",
 *   defaultRules: false,
 * });
 * ```
 *
 * ### Configuring the Project
 * **Example:** Scrub data and restrict browser origins
 * ```typescript
 * const project = yield* Sentry.Project("Web", {
 *   organization: "acme",
 *   teams: ["frontend"],
 *   platform: "javascript-react",
 *   allowedDomains: ["https://app.example.com"],
 *   scrubIPAddresses: true,
 *   sensitiveFields: ["password", "token"],
 *   resolveAge: 24 * 14,
 * });
 * ```
 *
 * ### Looking up an existing project
 * **Example:** Reference a project created in the Sentry UI
 * ```typescript
 * const project = Sentry.Project.lookup({ organization: "acme", slug: "legacy-api" });
 * ```
 *
 * @resource
 * @product Project
 */
export const Project = Resource<Project>("Sentry.Project");

const SETTINGS = [
  "resolveAge",
  "subjectPrefix",
  "allowedDomains",
  "scrubIPAddresses",
  "dataScrubber",
  "dataScrubberDefaults",
  "sensitiveFields",
  "safeFields",
  "verifySSL",
  "defaultEnvironment",
  "scrapeJavaScript",
  "enableAutoReleaseCreation",
] as const satisfies ReadonlyArray<keyof ProjectSettings & keyof Sentry.GetProjectResponse>;

type ProjectResponse = Sentry.GetProjectResponse;

const toAttrs = (organization: string, project: ProjectResponse): ProjectAttributes => ({
  id: project.id,
  slug: project.slug,
  name: project.name,
  organization,
  platform: project.platform,
  teams: project.teams.map((team) => team.slug).sort(),
  dateCreated: project.dateCreated,
});

/**
 * Only the managed settings whose observed value differs from the desired
 * one: Sentry's project PUT is a partial update.
 */
const settingsDelta = (desired: ProjectSettings, observed: ProjectResponse) => {
  const delta: Partial<Record<(typeof SETTINGS)[number], unknown>> = {};
  for (const key of SETTINGS) {
    const value = desired[key];
    if (value !== undefined && !deepEqual(value, observed[key])) delta[key] = value;
  }
  return delta;
};

export const ProjectProvider = () =>
  Provider.effect(
    Project,
    Effect.gen(function* () {
      const create = yield* Sentry.createTeamProject;
      const get = yield* Sentry.getProject;
      const update = yield* Sentry.updateProject;
      const del = yield* Sentry.deleteProject;
      const addTeam = yield* Sentry.addProjectTeam;
      const removeTeam = yield* Sentry.deleteProjectTeam;

      const desiredSlug = (id: string, instanceId: string, props: ProjectProps) =>
        props.slug
          ? Effect.succeed(props.slug)
          : createPhysicalName({ id, instanceId, lowercase: true, maxLength: SLUG_MAX_LENGTH });

      const observe = (organization: string, slug: string) =>
        get({ organization_id_or_slug: organization, project_id_or_slug: slug }).pipe(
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
          const project = yield* observe(organization, slug);
          if (!project) return undefined;
          const attrs = toAttrs(organization, project);
          // Sentry projects carry no tags, so a project is ours only when
          // state says so (or it is the generation being replaced).
          return output ? attrs : unownedUnlessPrevious(attrs, previous, "id");
        }),
        reconcile: Effect.fn(function* ({ id, instanceId, news, output }) {
          const organization = news.organization;
          const slug = yield* desiredSlug(id, instanceId, news);
          const name = news.name ?? slug;
          const org = { organization_id_or_slug: organization };

          // Observe — by the slug in state (mid-rename), then the desired slug.
          let project =
            (output && output.organization === organization
              ? yield* observe(organization, output.slug)
              : undefined) ?? (yield* observe(organization, slug));

          // Ensure — create under the first team. A Conflict is a racing
          // create: read the winner back.
          if (!project) {
            yield* create({
              ...org,
              team_id_or_slug: news.teams[0],
              name,
              slug,
              platform: news.platform,
              default_rules: news.defaultRules,
            }).pipe(Effect.catchTag("Conflict", () => Effect.void));
            project = yield* get({ ...org, project_id_or_slug: slug });
          }

          // Sync identity and settings. The generated request type marks
          // the digest and security-token fields required, but the endpoint
          // is a partial update: send only what changed.
          let written = false;
          const delta: Record<string, unknown> = settingsDelta(news, project);
          if (project.slug !== slug) delta.slug = slug;
          if (project.name !== name) delta.name = name;
          if (news.platform !== undefined && project.platform !== news.platform) {
            delta.platform = news.platform;
          }
          if (Object.keys(delta).length > 0) {
            yield* update({
              ...org,
              project_id_or_slug: project.slug,
              ...delta,
            } as Sentry.UpdateProjectRequest);
            written = true;
          }

          // Sync team access against the observed teams.
          const observedTeams = new Set(project.teams.map((team) => team.slug));
          const desiredTeams = new Set(news.teams);
          for (const team of desiredTeams) {
            if (!observedTeams.has(team)) {
              yield* addTeam({ ...org, project_id_or_slug: slug, team_id_or_slug: team });
              written = true;
            }
          }
          for (const team of observedTeams) {
            if (!desiredTeams.has(team)) {
              yield* removeTeam({ ...org, project_id_or_slug: slug, team_id_or_slug: team }).pipe(
                Effect.catchTag("NotFound", () => Effect.void),
              );
              written = true;
            }
          }

          // Read back only after a write; otherwise the observed project is
          // already what the stack wants.
          const final = written ? yield* get({ ...org, project_id_or_slug: slug }) : project;
          for (const team of desiredTeams) {
            if (!final.teams.some((t) => t.slug === team)) {
              return yield* new ProjectTeamNotAttached({ project: slug, team });
            }
          }
          return toAttrs(organization, final);
        }),
        delete: Effect.fn(function* ({ output }) {
          yield* del({
            organization_id_or_slug: output.organization,
            project_id_or_slug: output.slug,
          }).pipe(Effect.catchTag("NotFound", () => Effect.void));
        }),
        lookup: Effect.fn(function* ({ organization, slug }) {
          const project = yield* observe(organization, slug);
          return project ? toAttrs(organization, project) : undefined;
        }),
      };
    }),
  );
