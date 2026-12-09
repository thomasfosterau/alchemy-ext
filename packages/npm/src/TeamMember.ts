import type { Credentials } from "@distilled.cloud/npm/Credentials";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import type * as HttpClient from "effect/http/HttpClient";
import { type NpmOtp, withOtp } from "./Otp.ts";
import type { Providers } from "./Providers.ts";
import * as Registry from "./Registry.ts";

export interface TeamMemberProps {
  /** npm organization (scope) without the `@`. Changing it triggers a replacement. */
  org: string;
  /** Team in the organization. Changing it triggers a replacement. */
  team: string;
  /**
   * npm username. They must already be a member of the organization (see
   * {@link OrgMember}). Changing it triggers a replacement.
   */
  user: string;
}

export interface TeamMemberAttributes {
  /** npm organization (scope) without the `@`. */
  org: string;
  /** Team in the organization. */
  team: string;
  /** npm username. */
  user: string;
}

export type TeamMember = Resource<
  "NPM.TeamMember",
  TeamMemberProps,
  TeamMemberAttributes,
  never,
  Providers
>;

/**
 * Adds an organization member to a team. Removing the resource takes them
 * off the team; they stay in the organization.
 *
 * Adding and removing members asks for a one-time password (or reads
 * `NPM_OTP`).
 * @see https://docs.npmjs.com/adding-organization-members-to-teams
 *
 * ### Team membership
 * **Example:** Put an organization member on a team
 * ```typescript
 * const member = yield* NPM.OrgMember("Alice", { org: "acme", user: "alice" });
 * yield* NPM.TeamMember("AliceDevelopers", {
 *   org: member.org,
 *   team: "developers",
 *   user: member.user,
 * });
 * ```
 *
 * @resource
 * @product Teams
 */
export const TeamMember = Resource<TeamMember>("NPM.TeamMember");

export const TeamMemberProvider = () =>
  Provider.effect(
    TeamMember,
    Effect.gen(function* () {
      const context = yield* Effect.context<Credentials | HttpClient.HttpClient | NpmOtp>();

      const isMember = (org: string, team: string, user: string) =>
        Registry.listTeamMembers({ orgName: org, teamName: team }).pipe(
          Effect.map((users) => users.includes(user)),
          // The team is gone, so the membership is too.
          Effect.catchTag("NotFound", () => Effect.succeed(false)),
        );

      return {
        stables: ["org", "team", "user"],
        diff: Effect.fn(function* ({ news, output }) {
          if (!isResolved(news)) return undefined;
          if (
            output &&
            (news.org !== output.org || news.team !== output.team || news.user !== output.user)
          ) {
            return { action: "replace" } as const;
          }
          return undefined;
        }),
        read: Effect.fn(function* ({ olds, output }) {
          const key = output ?? olds;
          if (!key) return undefined;
          return (yield* isMember(key.org, key.team, key.user))
            ? { org: key.org, team: key.team, user: key.user }
            : undefined;
        }, Effect.provideContext(context)),
        reconcile: Effect.fn(function* ({ news }) {
          if (!(yield* isMember(news.org, news.team, news.user))) {
            yield* Registry.addTeamMember({
              orgName: news.org,
              teamName: news.team,
              user: news.user,
            }).pipe(withOtp(`add ${news.user} to ${news.org}:${news.team}`));
          }
          return { org: news.org, team: news.team, user: news.user };
        }, Effect.provideContext(context)),
        delete: Effect.fn(function* ({ output }) {
          yield* Registry.removeTeamMember({
            orgName: output.org,
            teamName: output.team,
            user: output.user,
          }).pipe(
            withOtp(`remove ${output.user} from ${output.org}:${output.team}`),
            Effect.catchTag("NotFound", () => Effect.void),
          );
        }, Effect.provideContext(context)),
      };
    }),
  );
