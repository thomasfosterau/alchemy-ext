import * as Sentry from "@distilled.cloud/sentry";
import { unownedUnlessPrevious } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import type { Providers } from "./Providers.ts";

export interface TeamProps {
  /**
   * Slug of the organization that owns the team. Changing it triggers a
   * replacement.
   */
  organization: string;
  /**
   * Team slug, unique within the organization. Sentry allows lowercase
   * letters, numbers, hyphens and underscores. Changing it renames the team
   * in place.
   *
   * @default ${stack}-${id}-${stage}-${suffix}, lowercased
   */
  slug?: string;
  /**
   * Display name of the team.
   *
   * @default the slug
   */
  name?: string;
}

export interface TeamAttributes {
  /** Team ID. */
  id: string;
  /** Team slug, unique within the organization. */
  slug: string;
  /** Display name of the team. */
  name: string;
  /** Slug of the organization that owns the team. */
  organization: string;
  /** When the team was created (ISO 8601). */
  dateCreated: string | null;
}

export type Team = Resource<"Sentry.Team", TeamProps, TeamAttributes, never, Providers, TeamLookup>;

/**
 * Props for {@link Team.lookup}: find a team this stack doesn't manage.
 */
export interface TeamLookup {
  /** Slug of the organization that owns the team. */
  organization: string;
  /** Team slug. */
  slug: string;
}

/**
 * A Sentry team. Teams own projects: a project is created under a team and
 * its members get the project's alerts.
 * @see https://docs.sentry.io/api/teams/
 *
 * ### Creating a Team
 * **Example:** Team with a generated slug
 * ```typescript
 * const team = yield* Sentry.Team("Backend", {
 *   organization: "acme",
 * });
 * ```
 *
 * **Example:** Team with an explicit slug and name
 * ```typescript
 * const team = yield* Sentry.Team("Backend", {
 *   organization: "acme",
 *   slug: "backend",
 *   name: "Backend",
 * });
 * ```
 *
 * ### Looking up an existing team
 * **Example:** Reference a team created in the Sentry UI
 * ```typescript
 * const team = Sentry.Team.lookup({ organization: "acme", slug: "platform" });
 * ```
 *
 * @resource
 * @product Team
 */
export const Team = Resource<Team>("Sentry.Team");

/** Sentry caps slugs at 50 characters. */
export const SLUG_MAX_LENGTH = 50;

const toAttrs = (organization: string, team: Sentry.GetTeamResponse): TeamAttributes => ({
  id: team.id,
  slug: team.slug,
  name: team.name,
  organization,
  dateCreated: team.dateCreated,
});

export const TeamProvider = () =>
  Provider.effect(
    Team,
    Effect.gen(function* () {
      const create = yield* Sentry.createOrganizationTeam;
      const get = yield* Sentry.getTeam;
      const update = yield* Sentry.updateTeam;
      const del = yield* Sentry.deleteTeam;

      const desiredSlug = (id: string, instanceId: string, news: TeamProps) =>
        news.slug
          ? Effect.succeed(news.slug)
          : createPhysicalName({ id, instanceId, lowercase: true, maxLength: SLUG_MAX_LENGTH });

      const observe = (organization: string, slug: string) =>
        get({ organization_id_or_slug: organization, team_id_or_slug: slug }).pipe(
          Effect.catchTag("NotFound", () => Effect.undefined),
        );

      return {
        stables: ["id", "organization"],
        diff: Effect.fn(function* ({ id, instanceId, news, output }) {
          if (!isResolved(news)) return undefined;
          if (output && news.organization !== output.organization) {
            return { action: "replace" } as const;
          }
          if (!output) return undefined;
          const slug = yield* desiredSlug(id, instanceId, news);
          if (slug !== output.slug || (news.name ?? slug) !== output.name) {
            return { action: "update" } as const;
          }
          return undefined;
        }),
        read: Effect.fn(function* ({ id, instanceId, olds, output, previous }) {
          const organization = output?.organization ?? olds?.organization;
          if (!organization) return undefined;
          const slug = output?.slug ?? (yield* desiredSlug(id, instanceId, olds));
          const team = yield* observe(organization, slug);
          if (!team) return undefined;
          const attrs = toAttrs(organization, team);
          // Sentry teams carry no tags, so a team is ours only when state
          // says so (or it is the generation a replacement is replacing).
          return output ? attrs : unownedUnlessPrevious(attrs, previous, "id");
        }),
        reconcile: Effect.fn(function* ({ id, instanceId, news, output }) {
          const organization = news.organization;
          const slug = yield* desiredSlug(id, instanceId, news);
          const name = news.name ?? slug;

          // Observe — by the slug in state (the team may be mid-rename),
          // then by the desired slug.
          let team =
            (output && output.organization === organization
              ? yield* observe(organization, output.slug)
              : undefined) ?? (yield* observe(organization, slug));

          // Ensure — create it. A Conflict means a racing create won; read
          // it back and continue.
          if (!team) {
            team = yield* create({ organization_id_or_slug: organization, slug, name }).pipe(
              Effect.catchTag("Conflict", () =>
                get({ organization_id_or_slug: organization, team_id_or_slug: slug }),
              ),
            );
          }

          // Sync — slug and name are the only mutable fields.
          if (team.slug !== slug || team.name !== name) {
            team = yield* update({
              organization_id_or_slug: organization,
              team_id_or_slug: team.slug,
              slug,
              name,
            });
          }

          return toAttrs(organization, team);
        }),
        delete: Effect.fn(function* ({ output }) {
          yield* del({
            organization_id_or_slug: output.organization,
            team_id_or_slug: output.slug,
          }).pipe(Effect.catchTag("NotFound", () => Effect.void));
        }),
        lookup: Effect.fn(function* ({ organization, slug }) {
          const team = yield* observe(organization, slug);
          return team ? toAttrs(organization, team) : undefined;
        }),
      };
    }),
  );
