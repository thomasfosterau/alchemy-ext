import { DEFAULT_API_BASE_URL } from "@distilled.cloud/posthog/Credentials";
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

export const POSTHOG_AUTH_PROVIDER_NAME = "PostHog";

export type PostHogAuthConfig = StoredAuthConfig;

/** Resolved PostHog credentials: a personal API key and the app host. */
export interface PostHogResolvedCredentials {
  /** Personal API key (`phx_...`). */
  apiKey: Redacted.Redacted<string>;
  /** App host, e.g. `https://us.posthog.com` or `https://eu.posthog.com`. */
  apiBaseUrl: string;
  source: { type: PostHogAuthConfig["method"] | "env"; details?: string };
}

const readEnvironment = Effect.gen(function* () {
  const apiKey =
    (yield* getEnvRedacted("POSTHOG_API_KEY")) ??
    (yield* getEnvRedacted("POSTHOG_PERSONAL_API_KEY"));
  if (!apiKey) {
    return yield* AuthError.make({
      message: "PostHog CI credentials not found. Set POSTHOG_API_KEY to a personal API key.",
    });
  }
  const apiBaseUrl = (yield* getEnv("POSTHOG_HOST")) ?? DEFAULT_API_BASE_URL;
  return { apiKey, apiBaseUrl, source: { type: "env" as const } };
});

const posthogAuth = makeStoredAuthProvider<PostHogResolvedCredentials>({
  provider: POSTHOG_AUTH_PROVIDER_NAME,
  fields: [
    {
      name: "apiKey",
      label: "PostHog personal API key",
      secret: true,
    },
    {
      name: "apiBaseUrl",
      label: "PostHog host (https://eu.posthog.com for EU Cloud, or your instance)",
      optional: true,
      placeholder: DEFAULT_API_BASE_URL,
    },
  ],
  toResolved: (values, source) => ({
    apiKey: storedSecret(values.apiKey) ?? Redacted.make(""),
    apiBaseUrl: storedValueText(values.apiBaseUrl) ?? DEFAULT_API_BASE_URL,
    source: { type: source },
  }),
  readEnvironment,
  environment: [
    {
      name: "POSTHOG_API_KEY",
      required: true,
      secret: true,
      alternatives: ["POSTHOG_PERSONAL_API_KEY"],
      description: "Personal API key with project and feature flag write scopes.",
    },
    {
      name: "POSTHOG_HOST",
      required: false,
      description: "App host. Defaults to https://us.posthog.com.",
    },
  ],
});

/**
 * Layer that registers the PostHog {@link AuthProvider} into the
 * {@link AuthProviders} registry when built. Included in {@link providers}
 * so `alchemy profile edit` can configure it.
 */
export const PostHogAuth = posthogAuth.layer;

/** Schema of PostHog's inline static-key values. */
export const PostHogStoredCredentials = posthogAuth.storedSchema;
export type PostHogStoredCredentials = typeof PostHogStoredCredentials.Type;
