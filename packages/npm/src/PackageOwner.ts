import type { Credentials } from "@distilled.cloud/npm/Credentials";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import type * as HttpClient from "effect/http/HttpClient";
import { type NpmOtp, withOtp } from "./Otp.ts";
import type { Providers } from "./Providers.ts";
import * as Registry from "./Registry.ts";

export interface PackageOwnerProps {
  /** Package, e.g. `@acme/sdk`. Changing it triggers a replacement. */
  package: string;
  /** npm username to make a maintainer. Changing it triggers a replacement. */
  user: string;
}

export interface PackageOwnerAttributes {
  /** Package. */
  package: string;
  /** npm username. */
  user: string;
}

export type PackageOwner = Resource<
  "NPM.PackageOwner",
  PackageOwnerProps,
  PackageOwnerAttributes,
  never,
  Providers
>;

/** Removing the user would leave the package with no maintainers. */
export class LastPackageOwner extends Data.TaggedError("LastPackageOwner")<{
  readonly package: string;
  readonly user: string;
}> {
  override get message() {
    return `${this.user} is the last maintainer of ${this.package}; npm requires at least one.`;
  }
}

/**
 * Makes a user a maintainer (owner) of a package, like `npm owner add`.
 * Maintainers can publish and change the package's settings. Removing the
 * resource removes them, unless they are the last maintainer.
 *
 * For packages in an organization, prefer {@link TeamPackageAccess}: npm
 * manages organization package maintainers through teams.
 *
 * On a package that requires two-factor authentication, changing owners
 * asks for a one-time password (or reads `NPM_OTP`).
 * @see https://docs.npmjs.com/cli/commands/npm-owner
 *
 * ### Maintainers
 * **Example:** Add a co-maintainer
 * ```typescript
 * yield* NPM.PackageOwner("SdkAlice", { package: "acme-sdk", user: "alice" });
 * ```
 *
 * @resource
 * @product Package Owners
 */
export const PackageOwner = Resource<PackageOwner>("NPM.PackageOwner");

const isOwner = (packument: Registry.Packument, user: string) =>
  (packument.maintainers ?? []).some((maintainer) => maintainer.name === user);

export const PackageOwnerProvider = () =>
  Provider.effect(
    PackageOwner,
    Effect.gen(function* () {
      const context = yield* Effect.context<Credentials | HttpClient.HttpClient | NpmOtp>();

      const setMaintainers = (
        packument: Registry.Packument,
        maintainers: Registry.Maintainer[],
        operation: string,
      ) =>
        Registry.putMaintainers({
          package: packument._id,
          rev: packument._rev,
          body: { _id: packument._id, _rev: packument._rev, maintainers },
        }).pipe(withOtp(operation));

      return {
        stables: ["package", "user"],
        diff: Effect.fn(function* ({ news, output }) {
          if (!isResolved(news)) return undefined;
          if (output && (news.package !== output.package || news.user !== output.user)) {
            return { action: "replace" } as const;
          }
          return undefined;
        }),
        read: Effect.fn(function* ({ olds, output }) {
          const key = output ?? olds;
          if (!key) return undefined;
          const packument = yield* Registry.readPackument(key.package).pipe(
            Effect.catchTag("NotFound", () => Effect.undefined),
          );
          return packument && isOwner(packument, key.user)
            ? { package: key.package, user: key.user }
            : undefined;
        }, Effect.provideContext(context)),
        reconcile: Effect.fn(
          function* ({ news }) {
            const packument = yield* Registry.readPackument(news.package);
            if (!isOwner(packument, news.user)) {
              const user = yield* Registry.getUser({ user: news.user });
              yield* setMaintainers(
                packument,
                [
                  ...(packument.maintainers ?? []),
                  { name: user.name, ...(user.email ? { email: user.email } : {}) },
                ],
                `add ${news.user} as a maintainer of ${news.package}`,
              );
            }
            return { package: news.package, user: news.user };
          },
          Registry.retryOnConflict,
          Effect.provideContext(context),
        ),
        delete: Effect.fn(
          function* ({ output }) {
            const packument = yield* Registry.readPackument(output.package).pipe(
              Effect.catchTag("NotFound", () => Effect.undefined),
            );
            if (!packument || !isOwner(packument, output.user)) return;
            const rest = (packument.maintainers ?? []).filter((m) => m.name !== output.user);
            if (rest.length === 0) {
              return yield* new LastPackageOwner({ package: output.package, user: output.user });
            }
            yield* setMaintainers(
              packument,
              rest,
              `remove ${output.user} as a maintainer of ${output.package}`,
            );
          },
          Registry.retryOnConflict,
          Effect.provideContext(context),
        ),
      };
    }),
  );
