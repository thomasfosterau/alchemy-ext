import * as Org from "@distilled.cloud/posthog/organizations";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { getSecretTokens, reveal, rotateSecretToken, type SecretTokens } from "./internal.ts";
import type { Providers } from "./Providers.ts";

export interface ProjectTokensProps {
  /**
   * ID of the project, e.g. `project.id`, or the `id` of a
   * `PostHog.Project.lookup` for a project the stack doesn't own. Changing
   * it triggers a replacement.
   */
  project: number | string;
  /**
   * ID of the organization that owns the project.
   *
   * @default "@current", the API key's current organization
   */
  organization?: string;
  /**
   * Raise this to reset the project API key (`phc_...`). The old key stops
   * working at once, so every client SDK must get the new one. Lowering it,
   * or setting it on the first deploy, resets nothing.
   */
  projectTokenVersion?: number;
  /**
   * Raise this to rotate the secret API key (`phs_...`) used for local
   * feature flag evaluation. The old key moves to `secretApiTokenBackup`
   * and keeps working until it is deleted in the PostHog UI, so servers can
   * move over without downtime. Lowering it, or setting it on the first
   * deploy, rotates nothing.
   */
  secretTokenVersion?: number;
}

export interface ProjectTokensAttributes {
  /** ID of the project. */
  project: string;
  /** ID of the organization that owns the project. */
  organization: string;
  /**
   * Project API key (`phc_...`). It is public: client SDKs send events and
   * evaluate flags with it.
   */
  apiToken: string;
  /**
   * Secret API key (`phs_...`) for local feature flag evaluation, or
   * `undefined` when the project has none yet.
   */
  secretApiToken: Redacted.Redacted<string> | undefined;
  /**
   * The secret API key before the last rotation. It works until it is
   * deleted in the PostHog UI.
   */
  secretApiTokenBackup: Redacted.Redacted<string> | undefined;
  /** The `projectTokenVersion` last applied. */
  projectTokenVersion: number | undefined;
  /** The `secretTokenVersion` last applied. */
  secretTokenVersion: number | undefined;
}

export type ProjectTokens = Resource<
  "PostHog.ProjectTokens",
  ProjectTokensProps,
  ProjectTokensAttributes,
  never,
  Providers
>;

/** The project the tokens belong to doesn't exist. */
export class ProjectTokensProjectNotFound extends Data.TaggedError("ProjectTokensProjectNotFound")<{
  readonly message: string;
}> {}

/** PostHog returned a project without a field the provider needs. */
export class ProjectTokensUnexpectedResponse extends Data.TaggedError(
  "ProjectTokensUnexpectedResponse",
)<{ readonly message: string }> {}

/**
 * The API tokens of an existing PostHog project, and a way to reset or
 * rotate them. It never creates or deletes a project: it reads one, owned by
 * this stack or not, and acts on it. Removing the resource changes nothing
 * in PostHog.
 *
 * A reset or rotation runs when `projectTokenVersion` or
 * `secretTokenVersion` goes up from the last deploy, and at no other time.
 * The first deploy records the versions as a baseline without rotating.
 *
 * The project key is reset with PostHog's project API. PostHog documents
 * rotating the secret key, and reading it, only on its deprecated
 * `/environments/` endpoints, so this resource uses those for the secret
 * key until PostHog offers a project-level route.
 * @see https://posthog.com/docs/api/projects
 *
 * ### Reading the tokens
 * **Example:** Tokens of a project made in the PostHog UI
 * ```typescript
 * const project = PostHog.Project.lookup({ name: "Default project" });
 * const tokens = yield* PostHog.ProjectTokens("Tokens", { project: project.id });
 * // tokens.apiToken is public; tokens.secretApiToken is Redacted.
 * ```
 *
 * ### Rotating
 * **Example:** Rotate the secret key, then deploy again with a higher version
 * to rotate it again
 * ```typescript
 * const tokens = yield* PostHog.ProjectTokens("Tokens", {
 *   project: project.id,
 *   secretTokenVersion: 2, // was 1
 * });
 * // Servers move to tokens.secretApiToken while tokens.secretApiTokenBackup
 * // (the old key) keeps working. Pass both to secret bindings, never vars.
 * ```
 *
 * **Example:** Reset a leaked project key
 * ```typescript
 * const tokens = yield* PostHog.ProjectTokens("Tokens", {
 *   project: project.id,
 *   projectTokenVersion: 1, // was unset
 * });
 * ```
 *
 * @resource
 * @product Project
 */
export const ProjectTokens = Resource<ProjectTokens>("PostHog.ProjectTokens");

const CURRENT_ORGANIZATION = "@current";

/** Whether a version prop went up since the version last applied. */
export const raised = (next: number | undefined, applied: number | undefined) =>
  next !== undefined && next > (applied ?? Number.NEGATIVE_INFINITY);

const redact = (value: SecretTokens[keyof SecretTokens]) => {
  const revealed = reveal(value);
  return revealed ? Redacted.make(revealed) : undefined;
};

const toAttrs = Effect.fn(function* (
  project: Org.ProjectBackwardCompat,
  secrets: SecretTokens,
  versions: Pick<ProjectTokensAttributes, "projectTokenVersion" | "secretTokenVersion">,
) {
  const apiToken = reveal(project.api_token);
  if (project.id === undefined || !project.organization || !apiToken) {
    return yield* new ProjectTokensUnexpectedResponse({
      message: `PostHog project "${project.name}" is missing its id, organization or api_token`,
    });
  }
  return {
    project: String(project.id),
    organization: project.organization,
    apiToken,
    secretApiToken: redact(secrets.secret_api_token),
    secretApiTokenBackup: redact(secrets.secret_api_token_backup),
    ...versions,
  } satisfies ProjectTokensAttributes;
});

export const ProjectTokensProvider = () =>
  Provider.effect(
    ProjectTokens,
    Effect.gen(function* () {
      const get = yield* Org.getOrganizationsProject;
      const resetToken = yield* Org.organizationsProjectsResetTokenPartialUpdate;
      const getSecrets = yield* getSecretTokens;
      const rotate = yield* rotateSecretToken;

      const getProject = (organization: string, project: string) =>
        get({ organization_id: organization, id: Number(project) }).pipe(
          Effect.map((found) => (found.is_pending_deletion ? undefined : found)),
          Effect.catchTag("NotFound", () => Effect.undefined),
        );

      const secretsOf = (project: string) => getSecrets({ project_id: project, id: project });

      return {
        stables: ["project", "organization"],
        diff: Effect.fn(function* ({ news, output }) {
          if (!isResolved(news)) return undefined;
          if (output && String(news.project) !== output.project) {
            return { action: "replace" } as const;
          }
          return undefined;
        }),
        read: Effect.fn(function* ({ olds, output }) {
          const project = output?.project ?? (olds ? String(olds.project) : undefined);
          if (project === undefined) return undefined;
          const found = yield* getProject(
            output?.organization ?? olds?.organization ?? CURRENT_ORGANIZATION,
            project,
          );
          if (!found) return undefined;
          return yield* toAttrs(found, yield* secretsOf(project), {
            projectTokenVersion: output?.projectTokenVersion ?? olds?.projectTokenVersion,
            secretTokenVersion: output?.secretTokenVersion ?? olds?.secretTokenVersion,
          });
        }),
        reconcile: Effect.fn(function* ({ news, output }) {
          const project = String(news.project);
          const sameProject = output?.project === project;
          const organization =
            (sameProject ? output?.organization : undefined) ??
            news.organization ??
            CURRENT_ORGANIZATION;
          const versions = {
            projectTokenVersion: news.projectTokenVersion,
            secretTokenVersion: news.secretTokenVersion,
          };

          // Observe — the project must already exist.
          let found = yield* getProject(organization, project);
          if (!found) {
            if (output && sameProject) return output;
            return yield* new ProjectTokensProjectNotFound({
              message: `PostHog project ${project} not found in organization ${organization}`,
            });
          }

          // Ensure — nothing to create. On the first deploy the versions
          // are a baseline: rotating there would surprise a stack adopting a
          // project whose keys are already in use.
          const applied = sameProject ? output : undefined;
          if (!applied) return yield* toAttrs(found, yield* secretsOf(project), versions);

          // Sync — reset or rotate only on a raised version.
          if (raised(news.projectTokenVersion, applied.projectTokenVersion)) {
            found = yield* resetToken({ organization_id: organization, id: Number(project) });
          }
          const secrets = raised(news.secretTokenVersion, applied.secretTokenVersion)
            ? yield* rotate({ project_id: project, id: project })
            : yield* secretsOf(project);
          return yield* toAttrs(found, secrets, versions);
        }),
        // It observes a project; it never owns one.
        delete: Effect.fn(function* () {}),
      };
    }),
  );
