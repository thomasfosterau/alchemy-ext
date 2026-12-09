import type { Credentials } from "@distilled.cloud/npm/Credentials";
import * as Org from "@distilled.cloud/npm/org";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import type * as HttpClient from "effect/http/HttpClient";
import { type NpmOtp, withOtp } from "./Otp.ts";
import type { Providers } from "./Providers.ts";

export type OrgRole = "developer" | "admin" | "owner";

export interface OrgMemberProps {
  /** npm organization (scope) without the `@`. Changing it triggers a replacement. */
  org: string;
  /** npm username. Changing it triggers a replacement. */
  user: string;
  /**
   * Role in the organization. Developers can publish to packages their
   * teams have access to; admins also manage teams and members; owners
   * also manage billing and can delete the organization.
   *
   * @default "developer"
   */
  role?: OrgRole;
}

export interface OrgMemberAttributes {
  /** npm organization (scope) without the `@`. */
  org: string;
  /** npm username. */
  user: string;
  /** Role in the organization. */
  role: OrgRole;
  /**
   * `invited` until the user accepts the emailed invitation; the registry
   * lists only users who have joined.
   */
  status: "member" | "invited";
}

export type OrgMember = Resource<
  "NPM.OrgMember",
  OrgMemberProps,
  OrgMemberAttributes,
  never,
  Providers
>;

/**
 * A user's membership of an npm organization and their role in it. A user
 * who isn't a member yet is emailed an invitation. Removing the resource
 * removes them from the organization and its teams.
 *
 * Changing memberships asks for a one-time password (or reads `NPM_OTP`).
 * @see https://docs.npmjs.com/managing-organization-members
 *
 * ### Members
 * **Example:** Invite a developer
 * ```typescript
 * yield* NPM.OrgMember("Alice", { org: "acme", user: "alice" });
 * ```
 *
 * **Example:** An administrator
 * ```typescript
 * yield* NPM.OrgMember("Bob", { org: "acme", user: "bob", role: "admin" });
 * ```
 *
 * @resource
 * @product Organizations
 */
export const OrgMember = Resource<OrgMember>("NPM.OrgMember");

const asRole = (value: string | undefined): OrgRole | undefined =>
  value === "developer" || value === "admin" || value === "owner" ? value : undefined;

export const OrgMemberProvider = () =>
  Provider.effect(
    OrgMember,
    Effect.gen(function* () {
      const context = yield* Effect.context<Credentials | HttpClient.HttpClient | NpmOtp>();

      const observe = (org: string, user: string) =>
        Org.getOrgMembership({ orgName: org }).pipe(
          Effect.map((members) => asRole(members[user])),
          Effect.catchTag("NotFound", () => Effect.undefined),
        );

      return {
        stables: ["org", "user"],
        diff: Effect.fn(function* ({ news, output }) {
          if (!isResolved(news)) return undefined;
          if (output && (news.org !== output.org || news.user !== output.user)) {
            return { action: "replace" } as const;
          }
          return undefined;
        }),
        read: Effect.fn(function* ({ olds, output }) {
          const key = output ?? olds;
          if (!key) return undefined;
          const role = yield* observe(key.org, key.user);
          if (role) return { org: key.org, user: key.user, role, status: "member" as const };
          // Not listed: an outstanding invitation stays as recorded; a member
          // who left or was removed is gone.
          return output?.status === "invited" ? output : undefined;
        }, Effect.provideContext(context)),
        reconcile: Effect.fn(function* ({ news, output }) {
          const role = news.role ?? "developer";
          const observed = yield* observe(news.org, news.user);
          if (observed === role) {
            return { org: news.org, user: news.user, role, status: "member" as const };
          }
          // Don't send another invitation for one that is still open.
          if (!observed && output?.status === "invited" && output.role === role) {
            return output;
          }
          yield* Org.changeOrgMembership({ orgName: news.org, user: news.user, role }).pipe(
            withOtp(
              observed
                ? `make ${news.user} ${role} of ${news.org}`
                : `invite ${news.user} to ${news.org}`,
            ),
          );
          return {
            org: news.org,
            user: news.user,
            role,
            status: observed ? ("member" as const) : ("invited" as const),
          };
        }, Effect.provideContext(context)),
        delete: Effect.fn(function* ({ output }) {
          yield* Org.deleteOrgMembership({ orgName: output.org, user: output.user }).pipe(
            withOtp(`remove ${output.user} from ${output.org}`),
            Effect.catchTag("NotFound", () => Effect.void),
          );
        }, Effect.provideContext(context)),
      };
    }),
  );
