import * as Access from "@distilled.cloud/npm/access";
import type { Credentials } from "@distilled.cloud/npm/Credentials";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import type * as HttpClient from "effect/http/HttpClient";
import { type NpmOtp, withOtp } from "./Otp.ts";
import type { Providers } from "./Providers.ts";

export type TeamPackagePermission = "read-only" | "read-write";

export interface TeamPackageAccessProps {
  /** npm organization (scope) without the `@`, e.g. `acme`. Changing it triggers a replacement. */
  org: string;
  /** Team in the organization, e.g. `developers`. Changing it triggers a replacement. */
  team: string;
  /** Package the team gets access to, e.g. `@acme/sdk`. Changing it triggers a replacement. */
  package: string;
  /**
   * Access level. `read-write` lets team members publish.
   *
   * @default "read-write"
   */
  permissions?: TeamPackagePermission;
}

export interface TeamPackageAccessAttributes {
  /** npm organization (scope) without the `@`. */
  org: string;
  /** Team in the organization. */
  team: string;
  /** Package the team has access to. */
  package: string;
  /** Access level. */
  permissions: TeamPackagePermission;
}

export type TeamPackageAccess = Resource<
  "NPM.TeamPackageAccess",
  TeamPackageAccessProps,
  TeamPackageAccessAttributes,
  never,
  Providers
>;

/**
 * Grants an npm organization team access to a package. Removing the
 * resource revokes the team's access.
 *
 * On an account with two-factor authentication for writes, granting and
 * revoking asks for a one-time password (or reads `NPM_OTP`).
 * @see https://docs.npmjs.com/managing-team-access-to-organization-packages
 *
 * ### Granting access
 * **Example:** Let a team publish a package
 * ```typescript
 * yield* NPM.TeamPackageAccess("SdkDevelopers", {
 *   org: "acme",
 *   team: "developers",
 *   package: "@acme/sdk",
 * });
 * ```
 *
 * **Example:** Read-only access to a private package
 * ```typescript
 * yield* NPM.TeamPackageAccess("SdkReaders", {
 *   org: "acme",
 *   team: "contractors",
 *   package: "@acme/internal",
 *   permissions: "read-only",
 * });
 * ```
 *
 * @resource
 * @product Team Package Access
 */
export const TeamPackageAccess = Resource<TeamPackageAccess>("NPM.TeamPackageAccess");

/** The registry reports grants as `read`/`write` and takes `read-only`/`read-write`. */
const normalise = (value: string | undefined): TeamPackagePermission | undefined =>
  value === "write" || value === "read-write"
    ? "read-write"
    : value === "read" || value === "read-only"
      ? "read-only"
      : undefined;

export const TeamPackageAccessProvider = () =>
  Provider.effect(
    TeamPackageAccess,
    Effect.gen(function* () {
      const context = yield* Effect.context<Credentials | HttpClient.HttpClient | NpmOtp>();

      const observe = (org: string, team: string, pkg: string) =>
        Access.getTeamPackageGrants({ orgName: org, teamName: team }).pipe(
          Effect.map((grants) => normalise(grants[pkg])),
          // The team is gone, so the grant is too.
          Effect.catchTag("NotFound", () => Effect.undefined),
        );

      return {
        stables: ["org", "team", "package"],
        diff: Effect.fn(function* ({ news, output }) {
          if (!isResolved(news)) return undefined;
          if (
            output &&
            (news.org !== output.org ||
              news.team !== output.team ||
              news.package !== output.package)
          ) {
            return { action: "replace" } as const;
          }
          return undefined;
        }),
        read: Effect.fn(function* ({ olds, output }) {
          const key = output ?? olds;
          if (!key) return undefined;
          const permissions = yield* observe(key.org, key.team, key.package);
          return permissions
            ? { org: key.org, team: key.team, package: key.package, permissions }
            : undefined;
        }, Effect.provideContext(context)),
        reconcile: Effect.fn(function* ({ news }) {
          const permissions = news.permissions ?? "read-write";
          const observed = yield* observe(news.org, news.team, news.package);
          if (observed !== permissions) {
            // PUT is an upsert: it also changes an existing grant's level.
            yield* Access.createTeamPackageGrant({
              orgName: news.org,
              teamName: news.team,
              package: news.package,
              permissions,
            }).pipe(withOtp(`give ${news.org}:${news.team} access to ${news.package}`));
          }
          return { org: news.org, team: news.team, package: news.package, permissions };
        }, Effect.provideContext(context)),
        delete: Effect.fn(function* ({ output }) {
          // The generated request leaves out `package`, which the registry
          // reads from the DELETE body; the encoder passes it through.
          yield* Access.deleteTeamPackageGrant({
            orgName: output.org,
            teamName: output.team,
            package: output.package,
          } as Access.DeleteTeamPackageGrantRequest).pipe(
            withOtp(`revoke ${output.org}:${output.team} access to ${output.package}`),
            Effect.catchTag("NotFound", () => Effect.void),
          );
        }, Effect.provideContext(context)),
      };
    }),
  );
