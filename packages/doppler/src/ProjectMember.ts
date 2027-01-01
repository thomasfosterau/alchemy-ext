import * as Doppler from "@distilled.cloud/doppler";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import { orUndefinedIfMissing } from "./Client.ts";
import { noopWhen, replaceOnChange, sameSet } from "./Plan.ts";
import type { Providers } from "./Providers.ts";

export interface ProjectMemberProps {
  /** The project's slug. */
  readonly project: string;
  readonly type: "workplace_user" | "group" | "invite" | "service_account";
  /** The member's slug, such as a `ServiceAccount`'s. */
  readonly slug: string;
  /** The project role's identifier, such as `viewer`. */
  readonly role: string;
  /** The environment slugs it may reach. Doppler grants access per environment. */
  readonly environments: ReadonlyArray<string>;
}

export interface ProjectMemberAttributes {
  readonly project: string;
  readonly type: string;
  readonly slug: string;
  readonly role: string;
  readonly environments: ReadonlyArray<string>;
}

/**
 * A member's access to a Doppler project: its role, and the environments it can
 * reach. Access that already exists is only taken over with `adopt(true)`.
 *
 * @resource
 *
 * @section Granting access
 * @example A service account that reads one environment
 * ```typescript
 * yield* Doppler.ProjectMember("DeployAccess", {
 *   project: project.slug,
 *   type: "service_account",
 *   slug: account.slug,
 *   role: "viewer",
 *   environments: [staging.slug],
 * });
 * ```
 */
export interface ProjectMember extends Resource<
  "Doppler.ProjectMember",
  ProjectMemberProps,
  ProjectMemberAttributes,
  never,
  Providers
> {}
export const ProjectMember = Resource<ProjectMember>("Doppler.ProjectMember");

interface MemberRecord {
  readonly role?: { readonly identifier?: string | undefined } | undefined;
  readonly environments?: ReadonlyArray<string> | undefined;
}

const attributesOf = (
  props: ProjectMemberProps,
  member: MemberRecord,
): ProjectMemberAttributes => ({
  project: props.project,
  type: props.type,
  slug: props.slug,
  role: member.role?.identifier ?? "",
  environments: [...(member.environments ?? [])],
});

const getMember = (props: Pick<ProjectMemberProps, "project" | "type" | "slug">) =>
  orUndefinedIfMissing(
    Doppler.projectMembersGet({ project: props.project, type: props.type, slug: props.slug }),
  ).pipe(Effect.map((response) => response?.member));

const grant = (props: ProjectMemberProps) => ({
  project: props.project,
  type: props.type,
  slug: props.slug,
  role: props.role,
  environments: [...props.environments],
});

type Grant = Pick<ProjectMemberAttributes, "role" | "environments">;

const sameGrant = (left: Grant, right: Grant) =>
  left.role === right.role && sameSet(left.environments, right.environments);

const asRecord = (props: ProjectMemberProps): MemberRecord => ({
  role: { identifier: props.role },
  environments: props.environments,
});

export const ProjectMemberProvider = () =>
  Provider.succeed(ProjectMember, {
    stables: ["project", "type", "slug"],
    diff: ({ olds, news }) =>
      Effect.sync(() => {
        if (!isResolved(news)) return undefined;
        return (
          replaceOnChange(olds, news, ["project", "type", "slug"]) ??
          noopWhen(olds, (previous) => sameGrant(previous, news))
        );
      }),
    read: Effect.fn(function* ({ olds, output }) {
      const member = yield* getMember(olds);

      if (member === undefined) return undefined;
      const attributes = attributesOf(olds, member);
      return output === undefined ? Unowned(attributes) : attributes;
    }),
    reconcile: Effect.fn(function* ({ news }) {
      const observed = yield* getMember(news);
      if (observed === undefined) {
        const added = yield* Doppler.projectMembersAdd(grant(news));
        return attributesOf(news, added.member ?? asRecord(news));
      }
      const attributes = attributesOf(news, observed);
      if (sameGrant(attributes, news)) return attributes;
      const updated = yield* Doppler.projectMembersUpdate(grant(news));

      return attributesOf(news, updated.member ?? observed);
    }),
    delete: Effect.fn(function* ({ olds }) {
      yield* orUndefinedIfMissing(
        Doppler.projectMembersDelete({ project: olds.project, type: olds.type, slug: olds.slug }),
      );
    }),
  });
