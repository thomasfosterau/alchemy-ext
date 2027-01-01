import {
  PLANETSCALE_AUTH_PROVIDER_NAME,
  type PlanetscaleResolvedCredentials,
} from "@alchemy.run/planetscale/AuthProvider";
import {
  type Config as PlanetscaleClientConfig,
  Credentials,
  DEFAULT_API_BASE_URL,
} from "@distilled.cloud/planetscale/Credentials";
import { lazyCredentials } from "alchemy/Auth/Resolve";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

export { Credentials, DEFAULT_API_BASE_URL } from "@distilled.cloud/planetscale/Credentials";

/**
 * The PlanetScale login of the Alchemy profile, or CI's environment: the same
 * resolution as `Planetscale.fromAuthProvider`, on this package's own
 * `@distilled.cloud/planetscale` `Credentials` tag.
 */
export const fromAuthProvider = () =>
  Layer.effect(
    Credentials,
    Effect.gen(function* () {
      const apiBaseUrl = yield* Config.String("PLANETSCALE_API_BASE_URL").pipe(
        Config.withDefault(DEFAULT_API_BASE_URL),
      );
      // `Credentials` has no error channel: a failed resolution dies, and the
      // engine reports it as `CredentialsRequired`.
      return yield* lazyCredentials<PlanetscaleResolvedCredentials>()(
        PLANETSCALE_AUTH_PROVIDER_NAME,
        (creds): PlanetscaleClientConfig =>
          creds.type === "oauth"
            ? {
                type: "oauth",
                accessToken: creds.accessToken,
                organization: creds.organization,
                apiBaseUrl,
              }
            : {
                type: "serviceToken",
                tokenId: creds.tokenId,
                token: creds.token,
                organization: creds.organization,
                apiBaseUrl,
              },
        // An OAuth token expires; resolving again refreshes it.
        { expiresAt: (creds) => (creds.type === "oauth" ? creds.expires : undefined) },
      ).pipe(Effect.map(Effect.orDie));
    }),
  );

/** A `Credentials` provided from outside wins; otherwise {@link fromAuthProvider}. */
export const providedOrDefault = () =>
  // A fresh layer per call: layers are memoized by identity, so a shared
  // instance built once with nothing provided would shadow a provided one.
  Credentials.pipe(
    Effect.serviceOption,
    Effect.map((provided) =>
      Option.isSome(provided) ? Layer.succeed(Credentials, provided.value) : fromAuthProvider(),
    ),
    Layer.unwrap,
  );
