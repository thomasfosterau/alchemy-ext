import type { Credentials } from "@distilled.cloud/npm/Credentials";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import type * as HttpClient from "effect/http/HttpClient";
import { type NpmOtp, withOtp } from "./Otp.ts";
import type { Providers } from "./Providers.ts";
import * as Registry from "./Registry.ts";

export interface DistTagProps {
  /** Package, e.g. `@acme/sdk`. Changing it triggers a replacement. */
  package: string;
  /** Tag name, e.g. `beta` or `latest`. Changing it triggers a replacement. */
  tag: string;
  /** Published version the tag points at, e.g. `2.0.0-beta.3`. */
  version: string;
}

export interface DistTagAttributes {
  /** Package. */
  package: string;
  /** Tag name. */
  tag: string;
  /** Version the tag points at. */
  version: string;
}

export type DistTag = Resource<"NPM.DistTag", DistTagProps, DistTagAttributes, never, Providers>;

/**
 * Points a dist-tag of a package at a published version, like
 * `npm dist-tag add`. Removing the resource removes the tag, except
 * `latest`, which every package keeps and is left where it points.
 *
 * On a package that requires two-factor authentication, changing tags asks
 * for a one-time password (or reads `NPM_OTP`).
 * @see https://docs.npmjs.com/adding-dist-tags-to-packages
 *
 * ### Tags
 * **Example:** Point `beta` at a prerelease
 * ```typescript
 * yield* NPM.DistTag("SdkBeta", { package: "@acme/sdk", tag: "beta", version: "2.0.0-beta.3" });
 * ```
 *
 * **Example:** Roll `latest` back
 * ```typescript
 * yield* NPM.DistTag("SdkLatest", { package: "@acme/sdk", tag: "latest", version: "1.4.2" });
 * ```
 *
 * @resource
 * @product Dist-tags
 */
export const DistTag = Resource<DistTag>("NPM.DistTag");

export const DistTagProvider = () =>
  Provider.effect(
    DistTag,
    Effect.gen(function* () {
      const context = yield* Effect.context<Credentials | HttpClient.HttpClient | NpmOtp>();

      const observe = (pkg: string, tag: string) =>
        Registry.getDistTags({ package: pkg }).pipe(
          Effect.map((tags) => tags[tag]),
          Effect.catchTag("NotFound", () => Effect.undefined),
        );

      return {
        stables: ["package", "tag"],
        diff: Effect.fn(function* ({ news, output }) {
          if (!isResolved(news)) return undefined;
          if (output && (news.package !== output.package || news.tag !== output.tag)) {
            return { action: "replace" } as const;
          }
          return undefined;
        }),
        read: Effect.fn(function* ({ olds, output }) {
          const key = output ?? olds;
          if (!key) return undefined;
          const version = yield* observe(key.package, key.tag);
          return version ? { package: key.package, tag: key.tag, version } : undefined;
        }, Effect.provideContext(context)),
        reconcile: Effect.fn(function* ({ news }) {
          if ((yield* observe(news.package, news.tag)) !== news.version) {
            yield* Registry.putDistTag({
              package: news.package,
              tag: news.tag,
              version: news.version,
            }).pipe(withOtp(`tag ${news.package}@${news.version} as ${news.tag}`));
          }
          return { package: news.package, tag: news.tag, version: news.version };
        }, Effect.provideContext(context)),
        delete: Effect.fn(function* ({ output }) {
          // The registry refuses to remove `latest`.
          if (output.tag === "latest") return;
          yield* Registry.deleteDistTag({ package: output.package, tag: output.tag }).pipe(
            withOtp(`remove the ${output.tag} tag from ${output.package}`),
            Effect.catchTag("NotFound", () => Effect.void),
          );
        }, Effect.provideContext(context)),
      };
    }),
  );
