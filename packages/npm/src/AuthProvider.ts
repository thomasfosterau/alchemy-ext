import { DEFAULT_REGISTRY_URL } from "@distilled.cloud/npm/Credentials";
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

export const NPM_AUTH_PROVIDER_NAME = "NPM";

export type NpmAuthConfig = StoredAuthConfig;

/** Resolved npm credentials: an access token and the registry URL. */
export interface NpmResolvedCredentials {
  /**
   * npm access token: a session token from `npm login` or a granular access
   * token. Writes that need two-factor authentication refuse tokens created
   * with "bypass 2FA"; see {@link NpmOtp}.
   */
  token: Redacted.Redacted<string>;
  /** Registry URL. */
  registryUrl: string;
  source: { type: NpmAuthConfig["method"] | "env"; details?: string };
}

const readEnvironment = Effect.gen(function* () {
  const token = (yield* getEnvRedacted("NPM_TOKEN")) ?? (yield* getEnvRedacted("NODE_AUTH_TOKEN"));
  if (!token) {
    return yield* AuthError.make({ message: "npm credentials not found. Set NPM_TOKEN." });
  }
  const registryUrl =
    (yield* getEnv("NPM_API_BASE_URL")) ??
    (yield* getEnv("NPM_REGISTRY_URL")) ??
    DEFAULT_REGISTRY_URL;
  return { token, registryUrl, source: { type: "env" as const } };
});

const npmAuth = makeStoredAuthProvider<NpmResolvedCredentials>({
  provider: NPM_AUTH_PROVIDER_NAME,
  fields: [
    {
      name: "token",
      label: "npm access token (npm login session token or granular access token)",
      secret: true,
    },
    {
      name: "registryUrl",
      label: "Registry URL",
      optional: true,
      placeholder: DEFAULT_REGISTRY_URL,
    },
  ],
  toResolved: (values, source) => ({
    token: storedSecret(values.token) ?? Redacted.make(""),
    registryUrl: storedValueText(values.registryUrl) ?? DEFAULT_REGISTRY_URL,
    source: { type: source },
  }),
  readEnvironment,
  environment: [
    {
      name: "NPM_TOKEN",
      required: true,
      secret: true,
      alternatives: ["NODE_AUTH_TOKEN"],
      description: "npm access token for the account that manages the packages.",
    },
    {
      name: "NPM_API_BASE_URL",
      required: false,
      alternatives: ["NPM_REGISTRY_URL"],
      description: "Registry URL. Defaults to https://registry.npmjs.org.",
    },
    {
      name: "NPM_OTP",
      required: false,
      secret: true,
      description: "A current one-time password, for deploys without a terminal to prompt on.",
    },
    {
      name: "NPM_OTP_SECRET",
      required: false,
      secret: true,
      description: "A base32 TOTP seed used to derive current one-time passwords.",
    },
  ],
});

/**
 * Layer that registers the npm {@link AuthProvider} into the
 * {@link AuthProviders} registry when built. Included in {@link providers}
 * so `alchemy profile edit` can configure it.
 */
export const NpmAuth = npmAuth.layer;

/** Schema of npm's inline static-token values. */
export const NpmStoredCredentials = npmAuth.storedSchema;
export type NpmStoredCredentials = typeof NpmStoredCredentials.Type;
