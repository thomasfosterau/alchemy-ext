import * as Actions from "@distilled.cloud/github/actions";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import type { SettingsProviders } from "./Providers.ts";
import { settingLifecycle } from "./Settings.ts";

export interface ActionsPermissionsProps {
  readonly owner: string;
  readonly repository: string;
  /** Whether Actions run at all. */
  readonly enabled: boolean;
  /** Which actions workflows may use. */
  readonly allowedActions: "all" | "local_only" | "selected";
  /** Whether every action must be pinned to a full commit SHA. */
  readonly shaPinningRequired: boolean;
  /** The `GITHUB_TOKEN`'s permissions when a workflow states none. */
  readonly defaultWorkflowPermissions: "read" | "write";
  /** Whether `GITHUB_TOKEN` may approve pull requests. */
  readonly canApprovePullRequestReviews: boolean;
}

export type ActionsPermissionsAttributes = Omit<ActionsPermissionsProps, "owner" | "repository"> & {
  readonly owner: string;
  readonly repository: string;
};

/**
 * A repository's GitHub Actions permissions: whether Actions run, which
 * actions are allowed, SHA pinning and the default `GITHUB_TOKEN`
 * permissions. It is a setting, not an object: declaring it takes over
 * whatever is set, and destroying it leaves the repository as it is.
 *
 * @resource
 *
 * @section Setting Actions permissions
 * @example Pinned actions and a read-only token
 * ```typescript
 * const actions = yield* GitHub.ActionsPermissions("Actions", {
 *   owner: "acme",
 *   repository: "api",
 *   enabled: true,
 *   allowedActions: "all",
 *   shaPinningRequired: true,
 *   defaultWorkflowPermissions: "read",
 *   canApprovePullRequestReviews: false,
 * });
 * ```
 */
export interface ActionsPermissions extends Resource<
  "GitHub.ActionsPermissions",
  ActionsPermissionsProps,
  ActionsPermissionsAttributes,
  never,
  SettingsProviders
> {}
export const ActionsPermissions = Resource<ActionsPermissions>("GitHub.ActionsPermissions");

const observe = Effect.fn(function* (owner: string, repo: string) {
  const permissions = yield* Actions.getGithubActionsPermissionsRepository({ owner, repo });
  const workflow = yield* Actions.getGithubActionsDefaultWorkflowPermissionsRepository({
    owner,
    repo,
  });
  return {
    owner,
    repository: repo,
    enabled: permissions.enabled,
    allowedActions: permissions.allowed_actions ?? "all",
    shaPinningRequired: permissions.sha_pinning_required ?? false,
    defaultWorkflowPermissions: workflow.default_workflow_permissions,
    canApprovePullRequestReviews: workflow.can_approve_pull_request_reviews,
  } satisfies ActionsPermissionsAttributes;
});

export const ActionsPermissionsProvider = () =>
  Provider.succeed(ActionsPermissions, {
    ...settingLifecycle(observe),
    reconcile: Effect.fn(function* ({ news }) {
      const scope = { owner: news.owner, repo: news.repository };
      const live = yield* observe(news.owner, news.repository);
      if (
        live.enabled !== news.enabled ||
        live.allowedActions !== news.allowedActions ||
        live.shaPinningRequired !== news.shaPinningRequired
      ) {
        yield* Actions.setGithubActionsPermissionsRepository({
          ...scope,
          enabled: news.enabled,
          allowed_actions: news.allowedActions,
          sha_pinning_required: news.shaPinningRequired,
        });
      }
      if (
        live.defaultWorkflowPermissions !== news.defaultWorkflowPermissions ||
        live.canApprovePullRequestReviews !== news.canApprovePullRequestReviews
      ) {
        yield* Actions.setGithubActionsDefaultWorkflowPermissionsRepository({
          ...scope,
          default_workflow_permissions: news.defaultWorkflowPermissions,
          can_approve_pull_request_reviews: news.canApprovePullRequestReviews,
        });
      }
      return { ...news };
    }),
  });
