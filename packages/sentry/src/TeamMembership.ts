import * as Sentry from "@distilled.cloud/sentry";
import { unownedUnlessPrevious } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import type { MemberTeamRole } from "./Member.ts";
import type { Providers } from "./Providers.ts";

export interface TeamMembershipProps {
  /** Slug of the organization. Changing it triggers a replacement. */
  organization: string;
  /** Slug of the team. Changing it triggers a replacement. */
  team: string;
  /**
   * ID of the organization member (a {@link Member}'s `id`, not a user ID).
   * Changing it triggers a replacement.
   */
  member: string;
  /**
   * Role on the team. `undefined` leaves the role as it is.
   *
   * @default "contributor"
   */
  role?: MemberTeamRole;
}

export interface TeamMembershipAttributes {
  /** `${member}:${team}`. */
  id: string;
  /** Slug of the organization. */
  organization: string;
  /** Slug of the team. */
  team: string;
  /** ID of the organization member. */
  member: string;
  /** Role on the team, or `null` for the default from the member's org role. */
  role: string | null;
}

export type TeamMembership = Resource<
  "Sentry.TeamMembership",
  TeamMembershipProps,
  TeamMembershipAttributes,
  never,
  Providers
>;

/** Sentry accepted the request but didn't add the member to the team. */
export class TeamMembershipPending extends Data.TaggedError("TeamMembershipPending")<{
  readonly team: string;
  readonly member: string;
}> {
  override get message() {
    return `Sentry did not add member ${this.member} to team "${this.team}". The token may only be able to request access (org:read); use one with team:write or org:write.`;
  }
}

/**
 * A member's place on a team, for members this stack doesn't invite
 * itself. To manage a {@link Member}'s teams in one place, use its `teams`
 * prop instead; don't use both for the same member.
 * @see https://docs.sentry.io/api/teams/add-an-organization-member-to-a-team/
 *
 * ### Adding a Member to a Team
 * **Example:** Existing member as team admin
 * ```typescript
 * const alice = Sentry.Member.lookup({ organization: "acme", email: "alice@example.com" });
 * yield* Sentry.TeamMembership("AliceBackend", {
 *   organization: "acme",
 *   team: team.slug,
 *   member: alice.id,
 *   role: "admin",
 * });
 * ```
 *
 * @resource
 * @product Teams
 */
export const TeamMembership = Resource<TeamMembership>("Sentry.TeamMembership");

export const TeamMembershipProvider = () =>
  Provider.effect(
    TeamMembership,
    Effect.gen(function* () {
      const get = yield* Sentry.getOrganizationMember;
      const add = yield* Sentry.addOrganizationMemberTeam;
      const update = yield* Sentry.updateOrganizationMemberTeam;
      const remove = yield* Sentry.deleteOrganizationMemberTeam;

      const observe = (organization: string, member: string, team: string) =>
        get({ organization_id_or_slug: organization, member_id: member }).pipe(
          Effect.map((found) => found.teamRoles.find((t) => t.teamSlug === team)),
          Effect.map((membership): TeamMembershipAttributes | undefined =>
            membership
              ? {
                  id: `${member}:${team}`,
                  organization,
                  team,
                  member,
                  role: membership.role,
                }
              : undefined,
          ),
          Effect.catchTag("NotFound", () => Effect.undefined),
        );

      return {
        stables: ["id", "organization", "team", "member"],
        diff: Effect.fn(function* ({ news, output }) {
          if (!isResolved(news)) return undefined;
          if (
            output &&
            (news.organization !== output.organization ||
              news.team !== output.team ||
              news.member !== output.member)
          ) {
            return { action: "replace" } as const;
          }
          return undefined;
        }),
        read: Effect.fn(function* ({ olds, output, previous }) {
          const props = output ?? olds;
          if (!props) return undefined;
          const attrs = yield* observe(props.organization, props.member, props.team);
          if (!attrs) return undefined;
          return output ? attrs : unownedUnlessPrevious(attrs, previous, "id");
        }),
        reconcile: Effect.fn(function* ({ news }) {
          const { organization, team, member } = news;
          const scope = {
            organization_id_or_slug: organization,
            member_id: member,
            team_id_or_slug: team,
          };

          // Observe, then ensure.
          let attrs = yield* observe(organization, member, team);
          if (!attrs) {
            yield* add(scope);
            attrs = yield* observe(organization, member, team);
            // A 202 means Sentry only filed an access request.
            if (!attrs) return yield* new TeamMembershipPending({ team, member });
          }

          // Sync — the team role.
          if (news.role !== undefined && (attrs.role ?? "contributor") !== news.role) {
            yield* update({ ...scope, teamRole: news.role });
            attrs = { ...attrs, role: news.role };
          }

          return attrs;
        }),
        delete: Effect.fn(function* ({ output }) {
          yield* remove({
            organization_id_or_slug: output.organization,
            member_id: output.member,
            team_id_or_slug: output.team,
          }).pipe(Effect.catchTag("NotFound", () => Effect.void));
        }),
      };
    }),
  );
