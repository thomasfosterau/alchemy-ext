import type { DopplerResolvedCredentials } from "@alchemy.run/doppler";
import { check, Credentials, DEFAULT_API_BASE_URL } from "@distilled.cloud/doppler/Credentials";
import { lazyCredentials } from "alchemy/Auth/Resolve";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

export { Credentials, DEFAULT_API_BASE_URL } from "@distilled.cloud/doppler/Credentials";

/** The name `@alchemy.run/doppler` registers its auth provider under. */
const DOPPLER_AUTH_PROVIDER_NAME = "Doppler";

/** The Doppler login of the Alchemy profile, or CI's environment, resolved on first use. */
export const fromAuthProvider = () =>
  Layer.effect(
    Credentials,
    // `Credentials` has no error channel: a failed resolution dies, and the
    // engine reports it as `CredentialsRequired`.
    lazyCredentials<DopplerResolvedCredentials>()(DOPPLER_AUTH_PROVIDER_NAME, (resolved) => ({
      apiKey: resolved.token,
      apiBaseUrl: DEFAULT_API_BASE_URL,
    })).pipe(Effect.map((config) => config.pipe(Effect.flatMap(check), Effect.orDie))),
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
