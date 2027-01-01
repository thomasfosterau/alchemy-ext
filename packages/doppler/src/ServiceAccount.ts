import * as Doppler from "@distilled.cloud/doppler";
import { Unowned } from "alchemy/AdoptPolicy";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { orUndefinedIfMissing } from "./Client.ts";
import type { Providers } from "./Providers.ts";

export interface ServiceAccountProps {
  /** The display name. With no prior state, an existing account is found by it. */
  readonly name: string;
  /** The identifier of a workplace role (such as `no_access`). Left out, it is not changed. */
  readonly workplaceRole?: string | undefined;
}

export interface ServiceAccountAttributes {
  /** The slug every service-account call and project membership takes. */
  readonly slug: string;
  readonly name: string;
  readonly workplaceRole: string | null;
}

/**
 * A Doppler workplace service account. Grant it a project with
 * {@link ProjectMember}, and let CI sign in as it with
 * {@link ServiceAccountIdentity}. One that already exists under the same name
 * is only taken over with `adopt(true)`.
 *
 * @resource
 *
 * @section Creating a service account
 * @example An account with no workplace access of its own
 * ```typescript
 * const account = yield* Doppler.ServiceAccount("Deploy", {
 *   name: "api-staging",
 *   workplaceRole: "no_access",
 * });
 * ```
 */
export interface ServiceAccount extends Resource<
  "Doppler.ServiceAccount",
  ServiceAccountProps,
  ServiceAccountAttributes,
  never,
  Providers
> {}
export const ServiceAccount = Resource<ServiceAccount>("Doppler.ServiceAccount");

interface ServiceAccountRecord {
  readonly slug?: string | undefined;
  readonly name?: string | undefined;
  readonly workplace_role?: { readonly identifier?: string | undefined } | undefined;
}

const attributesOf = (
  props: ServiceAccountProps,
  account: ServiceAccountRecord,
): ServiceAccountAttributes => ({
  slug: account.slug ?? "",
  name: account.name ?? props.name,
  workplaceRole: account.workplace_role?.identifier ?? null,
});

const PAGE_SIZE = 100;

/** Every service account in the workplace, from `page` on. */
const listFrom = (
  page: number,
): Effect.Effect<
  ReadonlyArray<ServiceAccountRecord>,
  Doppler.ServiceAccountsListError,
  Doppler.DopplerOpContext
> =>
  Doppler.serviceAccountsList({ page, per_page: PAGE_SIZE }).pipe(
    Effect.flatMap((response) => {
      const items = response.service_accounts ?? [];
      return items.length < PAGE_SIZE
        ? Effect.succeed(items)
        : Effect.map(listFrom(page + 1), (rest) => [...items, ...rest]);
    }),
  );

const find = Effect.fn(function* (props: ServiceAccountProps, slug: string | undefined) {
  if (slug !== undefined) {
    const response = yield* orUndefinedIfMissing(Doppler.serviceAccountsGet({ slug }));
    return response?.service_account;
  }

  return Option.getOrUndefined(
    Array.findFirst(yield* listFrom(1), (account) => account.name === props.name),
  );
});

const workplaceRole = (identifier: string | undefined) =>
  identifier === undefined ? undefined : { identifier };

export const ServiceAccountProvider = () =>
  Provider.succeed(ServiceAccount, {
    stables: ["slug"],
    read: Effect.fn(function* ({ olds, output }) {
      const account = yield* find(olds, output?.slug);

      if (account === undefined) return undefined;
      const attributes = attributesOf(olds, account);
      return output === undefined ? Unowned(attributes) : attributes;
    }),
    reconcile: Effect.fn(function* ({ news, output }) {
      const observed = yield* find(news, output?.slug);
      if (observed === undefined) {
        const created = yield* Doppler.serviceAccountsCreate({
          name: news.name,
          workplace_role: workplaceRole(news.workplaceRole),
        });
        return attributesOf(news, created.service_account ?? {});
      }
      const attributes = attributesOf(news, observed);
      const roleDrifted =
        news.workplaceRole !== undefined && news.workplaceRole !== attributes.workplaceRole;
      if (attributes.name === news.name && !roleDrifted) return attributes;
      const updated = yield* Doppler.serviceAccountsUpdate({
        slug: attributes.slug,
        name: news.name,
        workplace_role: roleDrifted ? workplaceRole(news.workplaceRole) : undefined,
      });

      return attributesOf(news, updated.service_account ?? observed);
    }),
    delete: Effect.fn(function* ({ output }) {
      yield* orUndefinedIfMissing(Doppler.serviceAccountsDelete({ slug: output.slug }));
    }),
  });
