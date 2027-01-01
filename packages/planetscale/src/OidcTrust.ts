import { Credentials } from "@distilled.cloud/planetscale/Credentials";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import {
  createOidcTrust,
  deleteOidcTrust,
  getOidcTrust,
  listOidcTrusts,
  type OidcTrustRecord,
  updateOidcTrust,
} from "./Api.ts";
import {
  sameAccesses,
  sameConditions,
  type TrustAccess,
  type TrustCondition,
  toTrustAccess,
} from "./Plan.ts";
import type { ManagementProviders } from "./Providers.ts";

export interface OidcTrustProps {
  /** The organization. Left out, the signed-in credentials' organization. Changing it replaces the trust. */
  readonly organization?: string | undefined;
  /** The display name. With no prior state, an existing trust is found by it. */
  readonly name: string;
  /** The identity provider, one with a fixed issuer such as `github_actions`. Changing it replaces the trust. */
  readonly provider: string;
  /** The longest a minted service token lives, in seconds. */
  readonly maxTtlSeconds: number;
  /** The claims a token must carry. */
  readonly conditions: ReadonlyArray<TrustCondition>;
  /** The accesses a minted service token gets. */
  readonly accesses: ReadonlyArray<TrustAccess>;
}

export interface OidcTrustAttributes {
  /** The trust's id: what `PLANETSCALE_OIDC_TRUST_ID` names, and the audience suffix. */
  readonly trustId: string;
  readonly organization: string;
  readonly name: string;
  readonly provider: string;
  /** The audience a token must be requested for, `planetscale:<trust id>`. */
  readonly audience: string;
  readonly maxTtlSeconds: number;
  readonly conditions: ReadonlyArray<TrustCondition>;
  readonly accesses: ReadonlyArray<TrustAccess>;
}

/**
 * A PlanetScale OIDC trust: a CI job exchanges its OIDC token for a short-lived
 * PlanetScale service token, so no long-lived token is stored. A trust that
 * already exists under the same name and provider is only taken over with
 * `adopt(true)`.
 *
 * @resource
 *
 * @section Signing in from GitHub Actions
 * @example Only the staging Environment of one repository
 * ```typescript
 * const trust = yield* Planetscale.OidcTrust("Staging", {
 *   name: "api staging",
 *   provider: "github_actions",
 *   maxTtlSeconds: 1800,
 *   conditions: Planetscale.githubEnvironmentConditions({
 *     repositoryId: 1234,
 *     repositoryOwnerId: 5678,
 *     environment: "staging",
 *   }),
 *   accesses: [{ access: "connect_branch", database: "api" }],
 * });
 * ```
 */
export interface OidcTrust extends Resource<
  "Planetscale.OidcTrust",
  OidcTrustProps,
  OidcTrustAttributes,
  never,
  ManagementProviders
> {}
export const OidcTrust = Resource<OidcTrust>("Planetscale.OidcTrust");

const attributesOf = (organization: string, trust: OidcTrustRecord): OidcTrustAttributes => ({
  trustId: trust.id,
  organization,
  name: trust.display_name,
  provider: trust.provider,
  audience: trust.audience ?? `planetscale:${trust.id}`,
  maxTtlSeconds: trust.max_ttl_seconds,
  conditions: (trust.conditions ?? []).map(({ claim, value }) => ({ claim, value })),
  accesses: (trust.accesses ?? []).map(toTrustAccess),
});

const organizationOf = Effect.fn(function* (props: OidcTrustProps) {
  if (props.organization !== undefined) return props.organization;
  const credentials = yield* yield* Credentials;

  return credentials.organization;
});

/** Every trust in the organization, from `page` on. */
const listFrom = (
  organization: string,
  page: number | undefined,
): Effect.Effect<
  ReadonlyArray<OidcTrustRecord>,
  Effect.Error<ReturnType<typeof listOidcTrusts>>,
  Effect.Services<ReturnType<typeof listOidcTrusts>>
> =>
  listOidcTrusts({ organization, page }).pipe(
    Effect.flatMap(({ data, next_page }) =>
      typeof next_page === "number"
        ? Effect.map(listFrom(organization, next_page), (rest) => [...data, ...rest])
        : Effect.succeed(data),
    ),
  );

const find = Effect.fn(function* (
  organization: string,
  props: OidcTrustProps,
  trustId: string | undefined,
) {
  if (trustId !== undefined) {
    return yield* getOidcTrust({ organization, id: trustId }).pipe(
      Effect.catchTag("NotFound", () => Effect.undefined),
    );
  }
  const trusts = yield* listFrom(organization, undefined);

  // The provider too: a trust replaced for a new provider keeps its name, and
  // must not find the one it replaces.
  return Option.getOrUndefined(
    Array.findFirst(
      trusts,
      (trust) => trust.display_name === props.name && trust.provider === props.provider,
    ),
  );
});

const writable = (props: OidcTrustProps) => ({
  display_name: props.name,
  max_ttl_seconds: props.maxTtlSeconds,
  conditions: props.conditions.map(({ claim, value }) => ({ claim, value })),
  accesses: props.accesses.map(({ access, database }) =>
    database === undefined ? { access } : { access, database },
  ),
});

type Grant = Pick<OidcTrustProps, "name" | "maxTtlSeconds" | "conditions" | "accesses">;

const sameGrant = (left: Grant, right: Grant) =>
  left.name === right.name &&
  left.maxTtlSeconds === right.maxTtlSeconds &&
  sameConditions(left.conditions, right.conditions) &&
  sameAccesses(left.accesses, right.accesses);

export const OidcTrustProvider = () =>
  Provider.succeed(OidcTrust, {
    stables: ["trustId", "organization", "provider", "audience"],
    diff: ({ olds, news, output }) =>
      Effect.sync(() => {
        if (!isResolved(news) || olds === undefined) return undefined;
        // Left out, the organization stays the one the trust was created in.
        const previous = output?.organization ?? olds.organization;
        if ((news.organization ?? previous) !== previous || news.provider !== olds.provider) {
          return { action: "replace" as const };
        }
        // The same conditions and accesses in another order change nothing.
        return sameGrant(olds, news) ? { action: "noop" as const } : undefined;
      }),
    read: Effect.fn(function* ({ olds, output }) {
      const organization = output?.organization ?? (yield* organizationOf(olds));
      const trust = yield* find(organization, olds, output?.trustId);

      if (trust === undefined) return undefined;
      const attributes = attributesOf(organization, trust);
      return output === undefined ? Unowned(attributes) : attributes;
    }),
    reconcile: Effect.fn(function* ({ news, output }) {
      const organization = output?.organization ?? (yield* organizationOf(news));
      const observed = yield* find(organization, news, output?.trustId);
      if (observed === undefined) {
        const created = yield* createOidcTrust({
          organization,
          provider: news.provider,
          ...writable(news),
        });
        return attributesOf(organization, created);
      }
      const attributes = attributesOf(organization, observed);
      if (sameGrant(news, attributes)) return attributes;
      const updated = yield* updateOidcTrust({
        organization,
        id: attributes.trustId,
        ...writable(news),
      });

      return attributesOf(organization, updated);
    }),
    delete: Effect.fn(function* ({ output }) {
      yield* deleteOidcTrust({ organization: output.organization, id: output.trustId }).pipe(
        Effect.catchTag("NotFound", () => Effect.void),
      );
    }),
  });
