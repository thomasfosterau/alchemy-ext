import * as Access from "@distilled.cloud/npm/access";
import type { Credentials } from "@distilled.cloud/npm/Credentials";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import type * as HttpClient from "effect/http/HttpClient";
import { type NpmOtp, withOtp } from "./Otp.ts";
import type { Providers } from "./Providers.ts";

export interface PackageAccessProps {
  /** Package to configure, e.g. `@acme/sdk`. Changing it triggers a replacement. */
  package: string;
  /**
   * Who can install the package. Only scoped packages can be private, and
   * private packages need a paid plan.
   */
  access?: "public" | "private";
  /**
   * Require two-factor authentication to publish. Trusted publishing (OIDC)
   * is not affected.
   */
  requireTwoFactor?: boolean;
  /**
   * With {@link requireTwoFactor}, still accept granular access tokens that
   * bypass 2FA. Set `false` to allow only 2FA and trusted publishing:
   * npm's recommended setting once a {@link TrustedPublisher} is in place.
   */
  allowTokensToBypass?: boolean;
}

export interface PackageAccessAttributes {
  /** The package. */
  package: string;
  /** Whether the package is public. */
  public: boolean;
  /** Whether publishing requires two-factor authentication, as last set. */
  requireTwoFactor: boolean | undefined;
  /** Whether bypass-2FA tokens may still publish, as last set. */
  allowTokensToBypass: boolean | undefined;
}

export type PackageAccess = Resource<
  "NPM.PackageAccess",
  PackageAccessProps,
  PackageAccessAttributes,
  never,
  Providers
>;

/**
 * Visibility and publishing settings of an existing npm package. A setting
 * left `undefined` is not managed.
 *
 * Every package has these settings, so removing the resource leaves them as
 * they are. The registry doesn't report the two-factor settings back, so
 * Alchemy applies them when they change and on first deploy rather than
 * comparing against the registry.
 * @see https://docs.npmjs.com/requiring-2fa-for-package-publishing-and-settings-modification
 *
 * ### Publishing settings
 * **Example:** Allow only 2FA and trusted publishing
 * ```typescript
 * yield* NPM.PackageAccess("Sdk", {
 *   package: "@acme/sdk",
 *   requireTwoFactor: true,
 *   allowTokensToBypass: false,
 * });
 * ```
 *
 * ### Visibility
 * **Example:** Make a scoped package public
 * ```typescript
 * yield* NPM.PackageAccess("Sdk", { package: "@acme/sdk", access: "public" });
 * ```
 *
 * @resource
 * @product Package Access
 */
export const PackageAccess = Resource<PackageAccess>("NPM.PackageAccess");

export const PackageAccessProvider = () =>
  Provider.effect(
    PackageAccess,
    Effect.gen(function* () {
      const context = yield* Effect.context<Credentials | HttpClient.HttpClient | NpmOtp>();

      const visibility = (pkg: string) =>
        Access.getPackageVisibility({ escapedPackageName: pkg }).pipe(
          Effect.map((result) => result.public),
          Effect.catchTag("NotFound", () => Effect.undefined),
        );

      return {
        stables: ["package"],
        nuke: { singleton: true },
        diff: Effect.fn(function* ({ news, output }) {
          if (!isResolved(news)) return undefined;
          if (output && news.package !== output.package) return { action: "replace" } as const;
          return undefined;
        }),
        read: Effect.fn(function* ({ olds, output }) {
          const pkg = output?.package ?? olds?.package;
          if (!pkg) return undefined;
          const isPublic = yield* visibility(pkg);
          if (isPublic === undefined) return undefined;
          return {
            package: pkg,
            public: isPublic,
            requireTwoFactor: output?.requireTwoFactor,
            allowTokensToBypass: output?.allowTokensToBypass,
          };
        }, Effect.provideContext(context)),
        reconcile: Effect.fn(function* ({ news, olds, output }) {
          const pkg = news.package;
          const isPublic = yield* visibility(pkg);
          const body: Record<string, unknown> = {};

          // Visibility is observable: compare with the registry.
          if (news.access !== undefined && (news.access === "public") !== isPublic) {
            body.access = news.access;
          }
          // The 2FA settings aren't readable: send them when they changed or
          // were never applied by this resource.
          const applied = output !== undefined && olds !== undefined;
          if (
            news.requireTwoFactor !== undefined &&
            (!applied || olds.requireTwoFactor !== news.requireTwoFactor)
          ) {
            body.publish_requires_tfa = news.requireTwoFactor;
          }
          if (
            news.allowTokensToBypass !== undefined &&
            (!applied || olds.allowTokensToBypass !== news.allowTokensToBypass)
          ) {
            body.automation_token_overrides_tfa = news.allowTokensToBypass;
          }

          if (Object.keys(body).length > 0) {
            yield* Access.setPackageAccess({ escapedPackageName: pkg, ...body }).pipe(
              withOtp(`change the access settings of ${pkg}`),
            );
          }

          return {
            package: pkg,
            public: body.access !== undefined ? body.access === "public" : Boolean(isPublic),
            requireTwoFactor: news.requireTwoFactor ?? output?.requireTwoFactor,
            allowTokensToBypass: news.allowTokensToBypass ?? output?.allowTokensToBypass,
          };
        }, Effect.provideContext(context)),
        // Settings can't be removed from a package: leave them.
        delete: () => Effect.void,
      };
    }),
  );
