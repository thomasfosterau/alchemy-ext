import * as Keys from "@distilled.cloud/posthog/project_secret_api_keys";
import { unownedUnlessPrevious } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { findFirst, nameOrPhysical, reveal } from "./internal.ts";
import type { Providers } from "./Providers.ts";

export interface ProjectSecretApiKeyProps {
  /**
   * ID of the project the key belongs to, e.g. `project.id`. Changing it
   * triggers a replacement.
   */
  project: number | string;
  /**
   * Label, unique within the project.
   *
   * @default ${stack}-${id}-${stage}-${suffix}
   */
  label?: string;
  /**
   * What the key may do, e.g. `["endpoint:read"]` to call endpoints or
   * `["feature_flag:read"]` for local flag evaluation. `*` isn't allowed.
   */
  scopes: string[];
}

export interface ProjectSecretApiKeyAttributes {
  /** Key ID. */
  id: string;
  /** ID of the project the key belongs to. */
  project: string;
  /** Label. */
  label: string;
  /**
   * The key (`phs_...`). PostHog shows it only when the key is created, so
   * it is `undefined` for a key the stack adopted.
   */
  value: Redacted.Redacted<string> | undefined;
  /** Masked form of the key, safe to show, e.g. `phs_...a1b2`. */
  maskValue: string | undefined;
  /** What the key may do. */
  scopes: string[];
}

export type ProjectSecretApiKey = Resource<
  "PostHog.ProjectSecretApiKey",
  ProjectSecretApiKeyProps,
  ProjectSecretApiKeyAttributes,
  never,
  Providers
>;

/** PostHog returned a key without its id. */
export class ProjectSecretApiKeyUnexpectedResponse extends Data.TaggedError(
  "ProjectSecretApiKeyUnexpectedResponse",
)<{ readonly message: string }> {}

/**
 * A PostHog project secret API key: a project-scoped key for servers, such
 * as calling endpoints or evaluating feature flags locally, without a
 * personal API key tied to a user.
 *
 * The key's value is only shown when it is created. Replace the resource
 * (e.g. change its logical id) to issue a new key. Deleting the resource
 * revokes the key.
 * @see https://posthog.com/docs/api#project-secret-api-keys
 *
 * ### Creating a Key
 * **Example:** A key a server uses to call an endpoint
 * ```typescript
 * const key = yield* PostHog.ProjectSecretApiKey("EndpointsKey", {
 *   project: project.id,
 *   scopes: ["endpoint:read"],
 * });
 * // key.value is Redacted: pass it to a secret binding, never a plain var.
 * ```
 *
 * **Example:** Local feature flag evaluation in a server SDK
 * ```typescript
 * const key = yield* PostHog.ProjectSecretApiKey("FlagsKey", {
 *   project: project.id,
 *   scopes: ["feature_flag:read"],
 * });
 * ```
 *
 * @resource
 * @product Project
 */
export const ProjectSecretApiKey = Resource<ProjectSecretApiKey>("PostHog.ProjectSecretApiKey");

const sameScopes = (a: readonly string[], b: readonly string[] | undefined) =>
  [...new Set(a)].sort().join(" ") === [...new Set(b ?? [])].sort().join(" ");

const toAttrs = Effect.fn(function* (
  project: string,
  key: Keys.ProjectSecretAPIKey,
  known: Redacted.Redacted<string> | undefined,
) {
  if (key.id === undefined) {
    return yield* new ProjectSecretApiKeyUnexpectedResponse({
      message: `PostHog returned a project secret API key without an id in project ${project}`,
    });
  }
  const value = reveal(key.value);
  return {
    id: key.id,
    project,
    label: key.label ?? "",
    value: value ? Redacted.make(value) : known,
    maskValue: key.mask_value ?? undefined,
    scopes: [...(key.scopes ?? [])],
  } satisfies ProjectSecretApiKeyAttributes;
});

export const ProjectSecretApiKeyProvider = () =>
  Provider.effect(
    ProjectSecretApiKey,
    Effect.gen(function* () {
      const create = yield* Keys.createProjectSecretApiKey;
      const get = yield* Keys.getProjectSecretApiKey;
      const list = yield* Keys.listProjectSecretApiKeys;
      const patch = yield* Keys.updateProjectSecretApiKeysPartial;
      const del = yield* Keys.projectSecretApiKeysDestroy;

      const getById = (project: string, id: string) =>
        get({ project_id: project, id }).pipe(Effect.catchTag("NotFound", () => Effect.undefined));

      // Labels are unique within a project.
      const findByLabel = (project: string, label: string) =>
        findFirst(
          (paging) => list({ project_id: project, ...paging }),
          (key) => key.label === label,
        );

      return {
        stables: ["id", "project", "value"],
        diff: Effect.fn(function* ({ news, output }) {
          if (!isResolved(news)) return undefined;
          if (output && String(news.project) !== output.project) {
            return { action: "replace" } as const;
          }
          return undefined;
        }),
        read: Effect.fn(function* ({ id, instanceId, olds, output, previous }) {
          if (output) {
            const key = yield* getById(output.project, output.id);
            return key ? yield* toAttrs(output.project, key, output.value) : undefined;
          }
          if (!olds) return undefined;
          const project = String(olds.project);
          const key = yield* findByLabel(
            project,
            yield* nameOrPhysical(olds.label, id, instanceId),
          );
          if (!key) return undefined;
          return unownedUnlessPrevious(yield* toAttrs(project, key, undefined), previous, "id");
        }),
        reconcile: Effect.fn(function* ({ id, instanceId, news, output }) {
          const project = String(news.project);
          const label = yield* nameOrPhysical(news.label, id, instanceId);
          const known = output?.project === project ? output.value : undefined;

          // Observe — by id in state, then by label (a lost state write).
          let key =
            (output && output.project === project
              ? yield* getById(project, output.id)
              : undefined) ?? (yield* findByLabel(project, label));

          // Ensure — the only response that carries the key's value.
          if (!key) {
            return yield* toAttrs(
              project,
              yield* create({ project_id: project, label, scopes: news.scopes }),
              undefined,
            );
          }

          // Sync.
          if (key.label !== label || !sameScopes(news.scopes, key.scopes)) {
            const current = yield* toAttrs(project, key, known);
            key = yield* patch({ project_id: project, id: current.id, label, scopes: news.scopes });
          }
          return yield* toAttrs(project, key, known);
        }),
        delete: Effect.fn(function* ({ output }) {
          yield* del({ project_id: output.project, id: output.id }).pipe(
            Effect.catchTag("NotFound", () => Effect.void),
          );
        }),
      };
    }),
  );
