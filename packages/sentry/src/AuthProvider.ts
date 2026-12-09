import { DEFAULT_API_BASE_URL } from "@distilled.cloud/sentry/Credentials";
import { AuthError } from "alchemy/Auth/AuthProvider";
import { getEnv, getEnvRedacted } from "alchemy/Auth/Env";
import {
  makeStoredAuthProvider,
  storedSecret,
  storedValueText,
  type StoredAuthConfig,
} from "alchemy/Auth/StoredAuthProvider";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";

export const SENTRY_AUTH_PROVIDER_NAME = "Sentry";

export type SentryAuthConfig = StoredAuthConfig;

/**
 * Resolved Sentry credentials: an auth token (an organization token, an
 * internal integration token or a personal token) and the instance URL.
 */
export interface SentryResolvedCredentials {
  authToken: Redacted.Redacted<string>;
  /** Instance origin, e.g. `https://sentry.io` or `https://us.sentry.io`. */
  apiBaseUrl: string;
  source: { type: SentryAuthConfig["method"] | "env"; details?: string };
}

const readEnvironment = Effect.gen(function* () {
  const authToken =
    (yield* getEnvRedacted("SENTRY_AUTH_TOKEN")) ?? (yield* getEnvRedacted("SENTRY_API_KEY"));
  if (!authToken) {
    return yield* AuthError.make({
      message: "Sentry CI credentials not found. Set SENTRY_AUTH_TOKEN.",
    });
  }
  const apiBaseUrl =
    (yield* getEnv("SENTRY_URL")) ?? (yield* getEnv("SENTRY_API_BASE_URL")) ?? DEFAULT_API_BASE_URL;
  return { authToken, apiBaseUrl, source: { type: "env" as const } };
});

const sentryAuth = makeStoredAuthProvider<SentryResolvedCredentials>({
  provider: SENTRY_AUTH_PROVIDER_NAME,
  fields: [
    {
      name: "token",
      label: "Sentry auth token (organization, internal integration or personal token)",
      secret: true,
    },
    {
      name: "apiBaseUrl",
      label: "Sentry URL (regional host or self-hosted instance)",
      optional: true,
      placeholder: DEFAULT_API_BASE_URL,
    },
  ],
  toResolved: (values, source) => ({
    authToken: storedSecret(values.token) ?? Redacted.make(""),
    apiBaseUrl: storedValueText(values.apiBaseUrl) ?? DEFAULT_API_BASE_URL,
    source: { type: source },
  }),
  readEnvironment,
  environment: [
    {
      name: "SENTRY_AUTH_TOKEN",
      required: true,
      secret: true,
      alternatives: ["SENTRY_API_KEY"],
      description: "Auth token with project:admin and team:admin scopes.",
    },
    {
      name: "SENTRY_URL",
      required: false,
      alternatives: ["SENTRY_API_BASE_URL"],
      description:
        "Instance URL for regional or self-hosted Sentry. Defaults to https://sentry.io.",
    },
  ],
});

/**
 * Layer that registers the Sentry {@link AuthProvider} into the
 * {@link AuthProviders} registry when built. Included in
 * {@link providers} so `alchemy profile edit` can configure it.
 */
export const SentryAuth = sentryAuth.layer;

/** Schema of Sentry's inline static-token values. */
export const SentryStoredCredentials = sentryAuth.storedSchema;
export type SentryStoredCredentials = typeof SentryStoredCredentials.Type;
