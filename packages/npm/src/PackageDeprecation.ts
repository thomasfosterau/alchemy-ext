import type { Credentials } from "@distilled.cloud/npm/Credentials";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import type * as HttpClient from "effect/http/HttpClient";
import semver from "semver";
import { type NpmOtp, withOtp } from "./Otp.ts";
import type { Providers } from "./Providers.ts";
import * as Registry from "./Registry.ts";

export interface PackageDeprecationProps {
  /** Package, e.g. `@acme/sdk`. Changing it triggers a replacement. */
  package: string;
  /**
   * Semver range of versions to deprecate, prereleases included, e.g. `<2`
   * or `1.4.0`.
   *
   * @default "*"
   */
  versions?: string;
  /** Message `npm install` prints, e.g. `Upgrade to 2.x`. Must not be empty. */
  message: string;
}

export interface PackageDeprecationAttributes {
  /** Package. */
  package: string;
  /** Range of versions deprecated. */
  versions: string;
  /** Deprecation message. */
  message: string;
  /** Published versions the range matched, which carry the message. */
  deprecated: string[];
}

export type PackageDeprecation = Resource<
  "NPM.PackageDeprecation",
  PackageDeprecationProps,
  PackageDeprecationAttributes,
  never,
  Providers
>;

/**
 * Deprecates the published versions of a package in a range, like
 * `npm deprecate`. Versions published later that fall in the range are
 * deprecated on the next deploy. Removing the resource un-deprecates the
 * versions that still carry its message.
 *
 * On a package that requires two-factor authentication, this asks for a
 * one-time password (or reads `NPM_OTP`).
 * @see https://docs.npmjs.com/deprecating-and-undeprecating-packages-or-package-versions
 *
 * ### Deprecating versions
 * **Example:** Deprecate the 1.x line
 * ```typescript
 * yield* NPM.PackageDeprecation("SdkV1", {
 *   package: "@acme/sdk",
 *   versions: "<2",
 *   message: "1.x is no longer supported. Upgrade to 2.x.",
 * });
 * ```
 *
 * **Example:** Deprecate a whole package
 * ```typescript
 * yield* NPM.PackageDeprecation("OldSdk", {
 *   package: "acme-sdk",
 *   message: "Renamed to @acme/sdk.",
 * });
 * ```
 *
 * @resource
 * @product Deprecations
 */
export const PackageDeprecation = Resource<PackageDeprecation>("NPM.PackageDeprecation");

const inRange = (version: string, range: string) =>
  semver.satisfies(version, range, { includePrerelease: true });

const versionsOf = (packument: Registry.Packument) => Object.keys(packument.versions ?? {});

export const PackageDeprecationProvider = () =>
  Provider.effect(
    PackageDeprecation,
    Effect.gen(function* () {
      const context = yield* Effect.context<Credentials | HttpClient.HttpClient | NpmOtp>();

      /** Set each version's message; write the packument only if one changed. */
      const apply = (
        packument: Registry.Packument,
        messages: ReadonlyMap<string, string>,
        operation: string,
      ) =>
        Effect.gen(function* () {
          let changed = false;
          for (const [version, message] of messages) {
            const manifest = packument.versions?.[version];
            if (!manifest || (manifest.deprecated ?? "") === message) continue;
            manifest.deprecated = message;
            changed = true;
          }
          if (changed) {
            yield* Registry.putPackument({ package: packument._id, body: packument }).pipe(
              withOtp(operation),
            );
          }
        });

      return {
        stables: ["package"],
        diff: Effect.fn(function* ({ news, output }) {
          if (!isResolved(news)) return undefined;
          if (output && news.package !== output.package) return { action: "replace" } as const;
          return undefined;
        }),
        read: Effect.fn(function* ({ olds, output }) {
          const key = output ?? olds;
          if (!key) return undefined;
          const packument = yield* Registry.readPackument(key.package).pipe(
            Effect.catchTag("NotFound", () => Effect.undefined),
          );
          if (!packument) return undefined;
          const range = output?.versions ?? olds?.versions ?? "*";
          const message = output?.message ?? olds?.message ?? "";
          // Report the versions that carry the message, so a version that
          // lost it (or a new one in the range) shows as drift.
          const deprecated = versionsOf(packument).filter(
            (version) =>
              inRange(version, range) && packument.versions?.[version]?.deprecated === message,
          );
          if (deprecated.length === 0) return undefined;
          return { package: key.package, versions: range, message, deprecated };
        }, Effect.provideContext(context)),
        reconcile: Effect.fn(
          function* ({ news, output }) {
            const range = news.versions ?? "*";
            const packument = yield* Registry.readPackument(news.package);
            const matched = versionsOf(packument).filter((version) => inRange(version, range));
            const messages = new Map(matched.map((version) => [version, news.message]));
            // Versions the old range covered and the new one doesn't: lift our
            // message, leaving any other message alone.
            if (output) {
              for (const version of output.deprecated) {
                if (
                  !messages.has(version) &&
                  packument.versions?.[version]?.deprecated === output.message
                ) {
                  messages.set(version, "");
                }
              }
            }
            yield* apply(packument, messages, `deprecate ${news.package}@${range}`);
            return {
              package: news.package,
              versions: range,
              message: news.message,
              deprecated: matched,
            };
          },
          Registry.retryOnConflict,
          Effect.provideContext(context),
        ),
        delete: Effect.fn(
          function* ({ output }) {
            const packument = yield* Registry.readPackument(output.package).pipe(
              Effect.catchTag("NotFound", () => Effect.undefined),
            );
            if (!packument) return;
            const messages = new Map(
              versionsOf(packument)
                .filter(
                  (version) =>
                    inRange(version, output.versions) &&
                    packument.versions?.[version]?.deprecated === output.message,
                )
                .map((version) => [version, ""]),
            );
            yield* apply(packument, messages, `un-deprecate ${output.package}@${output.versions}`);
          },
          Registry.retryOnConflict,
          Effect.provideContext(context),
        ),
      };
    }),
  );
