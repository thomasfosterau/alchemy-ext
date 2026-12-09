import * as Sentry from "@distilled.cloud/sentry";
import { unownedUnlessPrevious } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import type { Providers } from "./Providers.ts";

/** Organization-level role of a member. */
export type MemberOrgRole = "member" | "admin" | "manager" | "owner" | "billing";

/** Team-level role of a member. */
export type MemberTeamRole = "contributor" | "admin";

/** A team the member belongs to: its slug, or its slug and the member's role. */
export type MemberTeam = string | { team: string; role: MemberTeamRole };

export interface MemberProps {
  /**
   * Slug of the organization. Changing it triggers a replacement.
   */
  organization: string;
  /**
   * Email address to invite. Changing it triggers a replacement.
   */
  email: string;
  /**
   * Organization-level role.
   *
   * @default "member"
   */
  orgRole?: MemberOrgRole;
  /**
   * Teams the member belongs to. Alchemy adds and removes team membership
   * to match this list; `undefined` leaves membership alone.
   */
  teams?: MemberTeam[];
  /**
   * Email the invitation. Applies on create only.
   *
   * @default true
   */
  sendInvite?: boolean;
}

export interface MemberAttributes {
  /** Member ID. Not the user's ID: invites have a member ID but no user. */
  id: string;
  /** Email address of the member. */
  email: string;
  /** Slug of the organization. */
  organization: string;
  /** Organization-level role. */
  orgRole: string;
  /** Whether the invitation hasn't been accepted yet. */
  pending: boolean;
  /** ID of the Sentry user, once the invitation is accepted. */
  userId: string | null;
  /** Slugs of the teams the member belongs to. */
  teams: string[];
  /** When the member was invited (ISO 8601). */
  dateCreated: string;
}

export type Member = Resource<
  "Sentry.Member",
  MemberProps,
  MemberAttributes,
  never,
  Providers,
  MemberLookup
>;

/** Props for {@link Member.lookup}: find a member this stack doesn't manage. */
export interface MemberLookup {
  /** Slug of the organization. */
  organization: string;
  /** Email address of the member. */
  email: string;
}

/**
 * A member of a Sentry organization, invited by email. Destroying it
 * removes the member from the organization.
 * @see https://docs.sentry.io/api/organizations/add-a-member-to-an-organization/
 *
 * ### Inviting a Member
 * **Example:** Invite someone to a team
 * ```typescript
 * const member = yield* Sentry.Member("Alice", {
 *   organization: "acme",
 *   email: "alice@example.com",
 *   teams: [team.slug],
 * });
 * ```
 *
 * **Example:** Manager who administers a team
 * ```typescript
 * const member = yield* Sentry.Member("Bob", {
 *   organization: "acme",
 *   email: "bob@example.com",
 *   orgRole: "manager",
 *   teams: [{ team: team.slug, role: "admin" }],
 * });
 * ```
 *
 * ### Looking up an existing member
 * **Example:** Add someone who already belongs to the organization to a team
 * ```typescript
 * const alice = Sentry.Member.lookup({ organization: "acme", email: "alice@example.com" });
 * yield* Sentry.TeamMembership("AliceBackend", {
 *   organization: "acme",
 *   team: team.slug,
 *   member: alice.id,
 * });
 * ```
 *
 * @resource
 * @product Members
 */
export const Member = Resource<Member>("Sentry.Member");

type MemberResponse = Sentry.GetOrganizationMemberResponse;

const toAttrs = (organization: string, member: MemberResponse): MemberAttributes => ({
  id: member.id,
  email: member.email,
  organization,
  orgRole: member.orgRole,
  pending: member.pending,
  userId: member.user?.id ?? null,
  teams: member.teamRoles.map((team) => team.teamSlug).sort(),
  dateCreated: member.dateCreated,
});

const normaliseTeams = (teams: MemberTeam[]) =>
  teams.map((team) =>
    typeof team === "string"
      ? { teamSlug: team, role: undefined }
      : { teamSlug: team.team, role: team.role },
  );

const teamsDiffer = (desired: MemberTeam[], member: MemberResponse) => {
  const wanted = normaliseTeams(desired);
  const observed = new Map(member.teamRoles.map((team) => [team.teamSlug, team.role]));
  if (wanted.length !== observed.size) return true;
  return wanted.some(
    ({ teamSlug, role }) =>
      !observed.has(teamSlug) ||
      // A null role is the default for the member's org role (contributor).
      (role !== undefined && (observed.get(teamSlug) ?? "contributor") !== role),
  );
};

export const MemberProvider = () =>
  Provider.effect(
    Member,
    Effect.gen(function* () {
      const add = yield* Sentry.addOrganizationMember;
      const get = yield* Sentry.getOrganizationMember;
      const list = yield* Sentry.listOrganizationMembers;
      const update = yield* Sentry.updateOrganizationMember;
      const del = yield* Sentry.deleteOrganizationMember;

      const getById = (organization: string, id: string) =>
        get({ organization_id_or_slug: organization, member_id: id }).pipe(
          Effect.catchTag("NotFound", () => Effect.undefined),
        );

      const findByEmail = (organization: string, email: string) =>
        list({ organization_id_or_slug: organization, query: `email:${email}` }).pipe(
          Effect.map((members) =>
            members.find((member) => member.email.toLowerCase() === email.toLowerCase()),
          ),
          Effect.flatMap((found) =>
            found ? getById(organization, found.id) : Effect.succeed(undefined),
          ),
        );

      return {
        stables: ["id", "organization", "email"],
        diff: Effect.fn(function* ({ news, output }) {
          if (!isResolved(news)) return undefined;
          if (
            output &&
            (news.organization !== output.organization ||
              news.email.toLowerCase() !== output.email.toLowerCase())
          ) {
            return { action: "replace" } as const;
          }
          return undefined;
        }),
        read: Effect.fn(function* ({ olds, output, previous }) {
          if (output) {
            const member = yield* getById(output.organization, output.id);
            return member ? toAttrs(output.organization, member) : undefined;
          }
          if (!olds) return undefined;
          const member = yield* findByEmail(olds.organization, olds.email);
          if (!member) return undefined;
          return unownedUnlessPrevious(toAttrs(olds.organization, member), previous, "id");
        }),
        reconcile: Effect.fn(function* ({ news, output }) {
          const organization = news.organization;
          const orgRole = news.orgRole ?? "member";
          const teamRoles = news.teams
            ? normaliseTeams(news.teams).map(({ teamSlug, role }) => ({
                teamSlug,
                role: role ?? "contributor",
              }))
            : undefined;

          // Observe — by the id in state, then by email.
          let member =
            (output && output.organization === organization
              ? yield* getById(organization, output.id)
              : undefined) ?? (yield* findByEmail(organization, news.email));

          // Ensure — invite them.
          if (!member) {
            const added = yield* add({
              organization_id_or_slug: organization,
              email: news.email,
              orgRole,
              ...(teamRoles ? { teamRoles } : {}),
              sendInvite: news.sendInvite ?? true,
            });
            member = yield* get({ organization_id_or_slug: organization, member_id: added.id });
          }

          // Sync — role and, when managed, team membership. `teamRoles`
          // replaces the member's teams.
          if (member.orgRole !== orgRole || (news.teams && teamsDiffer(news.teams, member))) {
            yield* update({
              organization_id_or_slug: organization,
              member_id: member.id,
              orgRole,
              ...(teamRoles ? { teamRoles } : {}),
            });
            member = yield* get({ organization_id_or_slug: organization, member_id: member.id });
          }

          return toAttrs(organization, member);
        }),
        delete: Effect.fn(function* ({ output }) {
          yield* del({
            organization_id_or_slug: output.organization,
            member_id: output.id,
          }).pipe(Effect.catchTag("NotFound", () => Effect.void));
        }),
        lookup: Effect.fn(function* ({ organization, email }) {
          const member = yield* findByEmail(organization, email);
          return member ? toAttrs(organization, member) : undefined;
        }),
      };
    }),
  );
