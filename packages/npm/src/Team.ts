import type { Credentials } from "@distilled.cloud/npm/Credentials";
import * as Teams from "@distilled.cloud/npm/team";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import type * as HttpClient from "effect/http/HttpClient";
import { type NpmOtp, withOtp } from "./Otp.ts";
import type { Providers } from "./Providers.ts";
import * as Registry from "./Registry.ts";

export interface TeamProps {
  /** npm organization (scope) without the `@`, e.g. `acme`. Changing it triggers a replacement. */
  org: string;
  /**
   * Team name: lowercase letters, digits, `-` and `_`. Changing it triggers
   * a replacement, which drops the old team's members and package access.
   */
  name: string;
  /**
   * Description shown on npmjs.com. npm has no endpoint to edit or read it
   * back, so it is set when the team is created and later changes are not
   * applied.
   */
  description?: string;
}

export interface TeamAttributes {
  /** npm organization (scope) without the `@`. */
  org: string;
  /** Team name. */
  name: string;
  /** `org:name`, as npm writes teams. */
  id: string;
  /** Description given when the team was created. */
  description: string | undefined;
}

export type Team = Resource<"NPM.Team", TeamProps, TeamAttributes, never, Providers>;

/**
 * A team in an npm organization. Give it members with {@link TeamMember}
 * and packages with {@link TeamPackageAccess}. Removing the resource
 * deletes the team.
 *
 * Creating and deleting teams asks for a one-time password (or reads
 * `NPM_OTP`).
 * @see https://docs.npmjs.com/creating-and-managing-teams
 *
 * ### Creating a team
 * **Example:** A team with a member and package access
 * ```typescript
 * const team = yield* NPM.Team("Developers", { org: "acme", name: "developers" });
 * yield* NPM.TeamMember("Alice", { org: team.org, team: team.name, user: "alice" });
 * yield* NPM.TeamPackageAccess("Sdk", { org: team.org, team: team.name, package: "@acme/sdk" });
 * ```
 *
 * @resource
 * @product Teams
 */
export const Team = Resource<Team>("NPM.Team");

export const TeamProvider = () =>
  Provider.effect(
    Team,
    Effect.gen(function* () {
      const context = yield* Effect.context<Credentials | HttpClient.HttpClient | NpmOtp>();

      const exists = (org: string, name: string) =>
        Teams.getScopeTeams({ orgName: org }).pipe(
          Effect.map((teams) => teams.includes(`${org}:${name}`)),
          Effect.catchTag("NotFound", () => Effect.succeed(false)),
        );

      const attrs = (org: string, name: string, description: string | undefined) => ({
        org,
        name,
        id: `${org}:${name}`,
        description,
      });

      return {
        stables: ["org", "name", "id"],
        diff: Effect.fn(function* ({ news, output }) {
          if (!isResolved(news)) return undefined;
          if (output && (news.org !== output.org || news.name !== output.name)) {
            return { action: "replace" } as const;
          }
          return undefined;
        }),
        read: Effect.fn(function* ({ olds, output }) {
          const key = output ?? olds;
          if (!key) return undefined;
          return (yield* exists(key.org, key.name))
            ? attrs(key.org, key.name, output?.description ?? olds?.description)
            : undefined;
        }, Effect.provideContext(context)),
        reconcile: Effect.fn(function* ({ news, output }) {
          if (!(yield* exists(news.org, news.name))) {
            yield* Teams.putScopeTeam({
              orgName: news.org,
              name: news.name,
              description: news.description,
            }).pipe(withOtp(`create the team ${news.org}:${news.name}`));
            return attrs(news.org, news.name, news.description);
          }
          if (output && news.description !== output.description) {
            yield* Effect.logWarning(
              `npm can't change a team's description: ${news.org}:${news.name} keeps the one it was created with.`,
            );
          }
          // An existing team (adopted, or a create whose state write was
          // lost) keeps the description it has; record what we know.
          return attrs(news.org, news.name, output?.description ?? news.description);
        }, Effect.provideContext(context)),
        delete: Effect.fn(function* ({ output }) {
          yield* Registry.deleteTeam({ orgName: output.org, teamName: output.name }).pipe(
            withOtp(`delete the team ${output.id}`),
            Effect.catchTag("NotFound", () => Effect.void),
          );
        }, Effect.provideContext(context)),
      };
    }),
  );
