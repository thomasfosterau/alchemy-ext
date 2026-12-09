import { Credentials } from "@distilled.cloud/sentry/Credentials";
import { lazyCredentials } from "alchemy/Auth/Resolve";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { SENTRY_AUTH_PROVIDER_NAME, type SentryResolvedCredentials } from "./AuthProvider.ts";

export {
  Credentials,
  CredentialsFromEnv,
  DEFAULT_API_BASE_URL,
} from "@distilled.cloud/sentry/Credentials";

/**
 * The generated Sentry operations address paths relative to the REST API
 * root (`/projects/{org}/{project}/`), so the base URL handed to the SDK
 * must end in `/api/0`. Users configure the instance origin
 * (`https://sentry.io`), so append the root unless it is already there.
 */
export const toApiRoot = (url: string): string => {
  const trimmed = url.replace(/\/+$/, "");
  return trimmed.endsWith("/api/0") ? trimmed : `${trimmed}/api/0`;
};

/**
 * Build a `Credentials` layer that resolves Sentry credentials via the
 * Alchemy AuthProvider using the configured profile.
 */
export const fromAuthProvider = () =>
  Layer.effect(
    Credentials,
    // `Credentials` has no error channel: a failed resolution dies, and the
    // engine reports it as `CredentialsRequired`.
    lazyCredentials<SentryResolvedCredentials>()(SENTRY_AUTH_PROVIDER_NAME, (creds) => ({
      apiKey: creds.authToken,
      apiBaseUrl: toApiRoot(creds.apiBaseUrl),
    })).pipe(Effect.map(Effect.orDie)),
  );

/**
 * The credentials {@link providers} use: a `Credentials` provided from
 * outside wins, otherwise {@link fromAuthProvider}. Either way the base URL
 * is normalised to the `/api/0` root.
 */
export const providedOrDefault = () =>
  // A fresh layer per call: layers are memoized by identity, so a shared
  // instance built once with nothing provided would shadow a provided one.
  Credentials.pipe(
    Effect.serviceOption,
    Effect.map((provided) =>
      Option.isSome(provided)
        ? Layer.succeed(
            Credentials,
            Effect.map(provided.value, (config) => ({
              ...config,
              apiBaseUrl: toApiRoot(config.apiBaseUrl),
            })),
          )
        : fromAuthProvider(),
    ),
    Layer.unwrap,
  );
