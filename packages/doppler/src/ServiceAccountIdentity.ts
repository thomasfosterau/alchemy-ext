import * as Doppler from "@distilled.cloud/doppler";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Record from "effect/Record";
import { orUndefinedIfMissing } from "./Client.ts";
import { noopWhen, replaceOnChange, sameClaims } from "./Plan.ts";
import type { Providers } from "./Providers.ts";

/**
 * The GitHub Actions OIDC discovery URL: the bare issuer, because Doppler
 * rejects a URL with a `.well-known` path.
 */
export const GITHUB_ACTIONS_DISCOVERY_URL = "https://token.actions.githubusercontent.com";

export interface ServiceAccountIdentityProps {
  /** The service account's slug. Changing it replaces the identity. */
  readonly serviceAccount: string;
  /** The display name. With no prior state, an existing identity is found by it. */
  readonly name: string;
  /**
   * The OIDC issuer, without a `.well-known` path, which Doppler refuses.
   *
   * @default GITHUB_ACTIONS_DISCOVERY_URL
   */
  readonly discoveryUrl?: string | undefined;
  /** `exact` matches each claim value literally; `wildcard` allows `*`. */
  readonly claimsType: "exact" | "wildcard";
  /** Claim name (or JSON Pointer) to the values it may take. `aud` and `sub` are required. */
  readonly claims: Readonly<Record<string, ReadonlyArray<string>>>;
  /** How long a minted Doppler token lives. */
  readonly ttlSeconds: number;
}

export interface ServiceAccountIdentityAttributes {
  /** The identity's id: what `DOPPLER_IDENTITY_ID` names. */
  readonly identityId: string;
  readonly serviceAccount: string;
  readonly name: string;
  readonly discoveryUrl: string;
  readonly claimsType: string;
  readonly claims: Readonly<Record<string, ReadonlyArray<string>>>;
  readonly ttlSeconds: number;
}

/**
 * An OIDC identity on a Doppler service account: a workload such as a GitHub
 * Actions job exchanges its OIDC token for a short-lived Doppler token.
 * Identities need a Team or Enterprise workplace. One that already exists
 * under the same name is only taken over with `adopt(true)`.
 *
 * @resource
 *
 * @section Signing in from GitHub Actions
 * @example Only the staging Environment of one repository
 * ```typescript
 * const identity = yield* Doppler.ServiceAccountIdentity("DeployIdentity", {
 *   serviceAccount: account.slug,
 *   name: "github-actions",
 *   claimsType: "exact",
 *   claims: {
 *     aud: ["https://github.com/acme"],
 *     sub: ["repo:acme/api:environment:staging"],
 *   },
 *   ttlSeconds: 1800,
 * });
 * ```
 */
export interface ServiceAccountIdentity extends Resource<
  "Doppler.ServiceAccountIdentity",
  ServiceAccountIdentityProps,
  ServiceAccountIdentityAttributes,
  never,
  Providers
> {}
export const ServiceAccountIdentity = Resource<ServiceAccountIdentity>(
  "Doppler.ServiceAccountIdentity",
);

interface IdentityRecord {
  readonly slug?: string | undefined;
  readonly name?: string | undefined;
  readonly config?:
    | {
        readonly discovery_url?: string | undefined;
        readonly claims_type?: string | undefined;
        readonly claims?:
          | { readonly [claim: string]: ReadonlyArray<string> | undefined }
          | undefined;
      }
    | undefined;
  readonly ttl_seconds?: number | undefined;
}

const attributesOf = (
  props: ServiceAccountIdentityProps,
  identity: IdentityRecord,
): ServiceAccountIdentityAttributes => {
  const config = identity.config ?? {};
  return {
    identityId: identity.slug ?? "",
    serviceAccount: props.serviceAccount,
    name: identity.name ?? props.name,
    discoveryUrl: config.discovery_url ?? "",
    claimsType: config.claims_type ?? "",
    claims: Record.map(config.claims ?? {}, (values) => values ?? []),
    ttlSeconds: identity.ttl_seconds ?? 0,
  };
};

const find = Effect.fn(function* (
  props: ServiceAccountIdentityProps,
  identityId: string | undefined,
) {
  if (identityId !== undefined) {
    const response = yield* orUndefinedIfMissing(
      Doppler.getV3workplaceserviceAccountsserviceAccountServiceAccountIdentitiesidentityIdentity({
        service_account: props.serviceAccount,
        identity: identityId,
      }),
    );
    return response?.identity;
  }
  const response = yield* orUndefinedIfMissing(
    Doppler.getV3workplaceserviceAccountsserviceAccountServiceAccountIdentities({
      service_account: props.serviceAccount,
    }),
  );

  return Option.getOrUndefined(
    Array.findFirst(response?.identities ?? [], (identity) => identity.name === props.name),
  );
});

const discoveryUrlOf = (props: ServiceAccountIdentityProps) =>
  props.discoveryUrl ?? GITHUB_ACTIONS_DISCOVERY_URL;

const body = (props: ServiceAccountIdentityProps) => ({
  service_account: props.serviceAccount,
  name: props.name,
  method: "oidc" as const,
  config: {
    discovery_url: discoveryUrlOf(props),
    claims_type: props.claimsType,
    claims: Record.map(props.claims, (values) => [...values]),
  },
  ttl_seconds: props.ttlSeconds,
});

/** Whether a live identity, or the previous props, already say what `props` ask for. */
const matches = (
  props: ServiceAccountIdentityProps,
  attributes: Omit<ServiceAccountIdentityAttributes, "identityId">,
) =>
  attributes.name === props.name &&
  attributes.discoveryUrl === discoveryUrlOf(props) &&
  attributes.claimsType === props.claimsType &&
  attributes.ttlSeconds === props.ttlSeconds &&
  sameClaims(attributes.claims, props.claims);

export const ServiceAccountIdentityProvider = () =>
  Provider.succeed(ServiceAccountIdentity, {
    stables: ["identityId", "serviceAccount"],
    diff: ({ olds, news }) =>
      Effect.sync(() => {
        if (!isResolved(news)) return undefined;
        return (
          replaceOnChange(olds, news, ["serviceAccount"]) ??
          noopWhen(olds, (previous) =>
            matches(news, { ...previous, discoveryUrl: discoveryUrlOf(previous) }),
          )
        );
      }),
    read: Effect.fn(function* ({ olds, output }) {
      const identity = yield* find(olds, output?.identityId);

      if (identity === undefined) return undefined;
      const attributes = attributesOf(olds, identity);
      return output === undefined ? Unowned(attributes) : attributes;
    }),
    reconcile: Effect.fn(function* ({ news, output }) {
      const observed = yield* find(news, output?.identityId);
      if (observed === undefined) {
        const created =
          yield* Doppler.postV3workplaceserviceAccountsserviceAccountServiceAccountIdentities(
            body(news),
          );
        return attributesOf(news, created.identity ?? {});
      }
      const attributes = attributesOf(news, observed);
      if (matches(news, attributes)) return attributes;
      const updated =
        yield* Doppler.putV3workplaceserviceAccountsserviceAccountServiceAccountIdentitiesidentityIdentity(
          { ...body(news), identity: attributes.identityId },
        );

      return attributesOf(news, updated.identity ?? observed);
    }),
    delete: Effect.fn(function* ({ olds, output }) {
      yield* orUndefinedIfMissing(
        Doppler.deleteV3workplaceserviceAccountsserviceAccountServiceAccountIdentitiesidentityIdentity(
          { service_account: olds.serviceAccount, identity: output.identityId },
        ),
      );
    }),
  });
