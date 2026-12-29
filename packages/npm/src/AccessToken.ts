import type { Credentials } from "@distilled.cloud/npm/Credentials";
import * as Tokens from "@distilled.cloud/npm/token";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import type * as HttpClient from "effect/http/HttpClient";
import * as Redacted from "effect/Redacted";
import { NpmOtp } from "./Otp.ts";
import { NpmPassword } from "./Password.ts";
import type { Providers } from "./Providers.ts";

export type TokenPermission = "read-only" | "read-write" | "read-write-stage-only" | "no-access";

export interface AccessTokenProps {
  /** Token name shown on npmjs.com. */
  name: string;
  /** What the token is for. */
  description?: string;
  /**
   * Days until the token expires. npm caps read-write tokens at 90 days.
   *
   * @default 7 for read-write tokens, 30 for read-only tokens
   */
  expiresInDays?: number;
  /** Packages the token can access, e.g. `["@acme/sdk"]`, or `["*"]` for all. */
  packages?: string[];
  /** Scopes whose packages the token can access, e.g. `["@acme"]`. */
  scopes?: string[];
  /**
   * Access to {@link packages} and {@link scopes}. `read-write-stage-only`
   * can only publish to npm's staging area for a maintainer to approve.
   *
   * @default "read-only" when packages or scopes are given
   */
  packagesAndScopesPermission?: TokenPermission;
  /** Organizations the token can manage, e.g. `["acme"]`. */
  orgs?: string[];
  /**
   * Access to {@link orgs}.
   *
   * @default "read-only" when orgs are given
   */
  orgsPermission?: Exclude<TokenPermission, "read-write-stage-only">;
  /** IP ranges (CIDR) the token may be used from. */
  allowedIpRanges?: string[];
  /**
   * Let the token publish without two-factor authentication, for CI. Such
   * tokens can't manage tokens, access, teams or organizations.
   */
  bypassTwoFactor?: boolean;
}

export interface AccessTokenAttributes {
  /** Token ID (a UUID). */
  id: string;
  /** Token name. */
  name: string;
  /** The token. Only available from the deploy that created it. */
  token: Redacted.Redacted<string>;
  /** When the token expires, as an ISO 8601 timestamp. */
  expires: string | undefined;
}

export type AccessToken = Resource<
  "NPM.AccessToken",
  AccessTokenProps,
  AccessTokenAttributes,
  never,
  Providers
>;

/** The registry created a token but returned no ID or value. */
export class AccessTokenNotReturned extends Data.TaggedError("AccessTokenNotReturned")<{
  readonly name: string;
}> {
  override get message() {
    return `npm created the token ${this.name} but did not return it.`;
  }
}

/**
 * A granular npm access token, e.g. to give CI read access to private
 * packages. Tokens can't be edited: changing any property creates a new
 * token and revokes the old one. When the token expires or is revoked, the
 * next deploy creates a new one.
 *
 * Prefer {@link TrustedPublisher} for publishing from CI: it needs no
 * long-lived token.
 *
 * npm asks for the account password and a one-time password to create a
 * token, and a one-time password to revoke one. The password comes from
 * `NPM_PASSWORD` or a terminal prompt, and is not stored.
 * @see https://docs.npmjs.com/about-access-tokens
 *
 * ### Tokens
 * **Example:** A read-only token for installing private packages
 * ```typescript
 * const token = yield* NPM.AccessToken("CiInstall", {
 *   name: "ci-install",
 *   scopes: ["@acme"],
 *   expiresInDays: 365,
 * });
 * // token.token is Redacted: pass it to a secret store.
 * ```
 *
 * **Example:** A token that can only stage releases
 * ```typescript
 * yield* NPM.AccessToken("Release", {
 *   name: "release",
 *   packages: ["@acme/sdk"],
 *   packagesAndScopesPermission: "read-write-stage-only",
 *   expiresInDays: 90,
 * });
 * ```
 *
 * @resource
 * @product Access Tokens
 */
export const AccessToken = Resource<AccessToken>("NPM.AccessToken");

const canonical = (props: AccessTokenProps) =>
  JSON.stringify(
    Object.entries(props)
      .filter(([, value]) => value !== undefined)
      .map(([key, value]) => [
        key,
        Array.isArray(value)
          ? [...value].sort((a, b) => String(a).localeCompare(String(b)))
          : value,
      ])
      .sort(([a], [b]) => String(a).localeCompare(String(b))),
  );

const findToken = (id: string) =>
  Effect.gen(function* () {
    for (let page = 0; ; page++) {
      const result = yield* Tokens.listTokens({ page, perPage: 100 });
      const objects = result.objects ?? [];
      const found = objects.find((token) => token.key === id);
      if (found) return found;
      if (objects.length < 100) return undefined;
    }
  });

const isLive = (token: { revoked?: string | null; expiry?: string | null } | undefined) =>
  token !== undefined && !token.revoked && (!token.expiry || Date.parse(token.expiry) > Date.now());

export const AccessTokenProvider = () =>
  Provider.effect(
    AccessToken,
    Effect.gen(function* () {
      const context = yield* Effect.context<
        Credentials | HttpClient.HttpClient | NpmOtp | NpmPassword
      >();
      const otp = yield* NpmOtp;
      const passwords = yield* NpmPassword;

      return {
        stables: [],
        diff: Effect.fn(function* ({ news, olds, output }) {
          if (!isResolved(news)) return undefined;
          if (output && olds && canonical(news) !== canonical(olds)) {
            return { action: "replace" } as const;
          }
          return undefined;
        }),
        read: Effect.fn(function* ({ output }) {
          if (!output) return undefined;
          return isLive(yield* findToken(output.id)) ? output : undefined;
        }, Effect.provideContext(context)),
        reconcile: Effect.fn(function* ({ news, output }) {
          if (output && isLive(yield* findToken(output.id))) return output;

          const operation = `create the access token ${news.name}`;
          const password = yield* passwords.password(operation);
          const npmOtp = yield* otp.code(operation);
          const created = yield* Tokens.createToken({
            npmOtp,
            password,
            name: news.name,
            token_description: news.description,
            expires: news.expiresInDays,
            packages: news.packages,
            scopes: news.scopes,
            packages_and_scopes_permission: news.packagesAndScopesPermission,
            orgs: news.orgs,
            orgs_permission: news.orgsPermission,
            cidr: news.allowedIpRanges,
            bypass_2fa: news.bypassTwoFactor,
          });
          if (!created.key || !created.token) {
            return yield* new AccessTokenNotReturned({ name: news.name });
          }
          return {
            id: created.key,
            name: news.name,
            token: Redacted.isRedacted(created.token)
              ? created.token
              : Redacted.make(created.token),
            expires: created.expiry ?? undefined,
          };
        }, Effect.provideContext(context)),
        delete: Effect.fn(function* ({ output }) {
          const token = yield* findToken(output.id);
          if (!isLive(token)) return;
          const npmOtp = yield* otp.code(`revoke the access token ${output.name}`);
          yield* Tokens.deleteToken({ token: Redacted.make(output.id), npmOtp }).pipe(
            Effect.catchTag("NotFound", () => Effect.void),
          );
        }, Effect.provideContext(context)),
      };
    }),
  );
