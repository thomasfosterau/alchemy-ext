import * as Sentry from "@distilled.cloud/sentry";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import type { Providers } from "./Providers.ts";

/** Whom Sentry assigns new issues to from the ownership rules. */
export type ProjectOwnershipAutoAssignment =
  | "Auto Assign to Issue Owner"
  | "Auto Assign to Suspect Commits"
  | "Turn off Auto-Assignment";

export interface ProjectOwnershipProps {
  /**
   * Slug of the organization that owns the project. Changing it triggers a
   * replacement.
   */
  organization: string;
  /** Slug of the project. Changing it triggers a replacement. */
  project: string;
  /**
   * Ownership rules, one per line, e.g.
   * `path:src/billing/** #payments` or `url:*\/checkout* alice@example.com`.
   * Owners are `#team-slug` or a member's email.
   */
  rules: string;
  /**
   * Notify all project members when no rule matches.
   *
   * @default true
   */
  fallthrough?: boolean;
  /** Assign new issues automatically. */
  autoAssignment?: ProjectOwnershipAutoAssignment;
  /** Sync CODEOWNERS files from linked repositories on new releases. */
  codeownersAutoSync?: boolean;
}

export interface ProjectOwnershipAttributes {
  /** Slug of the project. */
  id: string;
  /** Slug of the organization that owns the project. */
  organization: string;
  /** Slug of the project. */
  project: string;
  /** Ownership rules. */
  rules: string;
  /** Whether project members are notified when no rule matches. */
  fallthrough: boolean;
  /** Auto-assignment setting. */
  autoAssignment: string;
  /** Whether CODEOWNERS files are synced. */
  codeownersAutoSync: boolean | null;
  /** When the rules were last changed (ISO 8601). */
  lastUpdated: string | null;
}

export type ProjectOwnership = Resource<
  "Sentry.ProjectOwnership",
  ProjectOwnershipProps,
  ProjectOwnershipAttributes,
  never,
  Providers
>;

/**
 * A project's ownership rules: which team or person owns issues by file
 * path, URL, tag or module. Sentry uses them to assign issues and route
 * alerts. A project has one set of rules, so destroying this resource
 * clears them.
 * @see https://docs.sentry.io/product/issues/ownership-rules/
 *
 * ### Setting Ownership Rules
 * **Example:** Route issues by path to teams
 * ```typescript
 * yield* Sentry.ProjectOwnership("ApiOwners", {
 *   organization: "acme",
 *   project: project.slug,
 *   rules: [
 *     `path:src/billing/** #${payments.slug}`,
 *     `path:src/auth/** #${identity.slug}`,
 *   ].join("\n"),
 *   autoAssignment: "Auto Assign to Issue Owner",
 * });
 * ```
 *
 * @resource
 * @product Ownership Rules
 */
export const ProjectOwnership = Resource<ProjectOwnership>("Sentry.ProjectOwnership");

const toAttrs = (
  organization: string,
  project: string,
  ownership: Sentry.GetProjectOwnershipResponse,
): ProjectOwnershipAttributes => ({
  id: project,
  organization,
  project,
  rules: ownership.raw ?? "",
  fallthrough: ownership.fallthrough,
  autoAssignment: ownership.autoAssignment,
  codeownersAutoSync: ownership.codeownersAutoSync,
  lastUpdated: ownership.lastUpdated,
});

export const ProjectOwnershipProvider = () =>
  Provider.effect(
    ProjectOwnership,
    Effect.gen(function* () {
      const get = yield* Sentry.getProjectOwnership;
      const update = yield* Sentry.updateProjectOwnership;

      const observe = (organization: string, project: string) =>
        get({ organization_id_or_slug: organization, project_id_or_slug: project });

      return {
        stables: ["id", "organization", "project"],
        diff: Effect.fn(function* ({ news, output }) {
          if (!isResolved(news)) return undefined;
          if (
            output &&
            (news.organization !== output.organization || news.project !== output.project)
          ) {
            return { action: "replace" } as const;
          }
          return undefined;
        }),
        // A project setting, not an object: it always exists, so there is
        // no ownership to check.
        read: Effect.fn(function* ({ olds, output }) {
          const props = output ?? olds;
          if (!props) return undefined;
          return toAttrs(
            props.organization,
            props.project,
            yield* observe(props.organization, props.project),
          );
        }),
        reconcile: Effect.fn(function* ({ news }) {
          const { organization, project } = news;
          const fallthrough = news.fallthrough ?? true;
          let ownership = yield* observe(organization, project);
          const delta: Record<string, unknown> = {};
          if ((ownership.raw ?? "") !== news.rules) delta.raw = news.rules;
          if (ownership.fallthrough !== fallthrough) delta.fallthrough = fallthrough;
          if (
            news.autoAssignment !== undefined &&
            ownership.autoAssignment !== news.autoAssignment
          ) {
            delta.autoAssignment = news.autoAssignment;
          }
          if (
            news.codeownersAutoSync !== undefined &&
            ownership.codeownersAutoSync !== news.codeownersAutoSync
          ) {
            delta.codeownersAutoSync = news.codeownersAutoSync;
          }
          if (Object.keys(delta).length > 0) {
            ownership = yield* update({
              organization_id_or_slug: organization,
              project_id_or_slug: project,
              ...delta,
            });
          }
          return toAttrs(organization, project, ownership);
        }),
        // Clear the rules; the other settings keep their last values.
        delete: Effect.fn(function* ({ output }) {
          yield* update({
            organization_id_or_slug: output.organization,
            project_id_or_slug: output.project,
            raw: "",
          }).pipe(Effect.catchTag("BadRequest", () => Effect.void));
        }),
      };
    }),
  );
