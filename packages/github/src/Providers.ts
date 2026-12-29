import {
  GITHUB_AUTH_PROVIDER_NAME,
  type GitHubResolvedCredentials,
  makeGitHubAuth,
} from "@alchemy.run/github/AuthProvider";
import {
  type Config,
  Credentials,
  DEFAULT_API_BASE_URL,
} from "@distilled.cloud/github/Credentials";
import { Retry as GitHubRetry } from "@distilled.cloud/github/Retry";
import { CredentialsStoreLive } from "alchemy/Auth/Credentials";
import { ProfileStoreLive } from "alchemy/Auth/Profile";
import { lazyCredentials } from "alchemy/Auth/Resolve";
import * as DeployRetry from "alchemy/DeployRetry";
import * as Provider from "alchemy/Provider";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import { ActionsPermissions, ActionsPermissionsProvider } from "./ActionsPermissions.ts";
import { SecuritySettings, SecuritySettingsProvider } from "./SecuritySettings.ts";

// Not "GitHub", which is `@alchemy.run/github`'s: a stack registers both.
export class Providers extends Provider.ProviderCollection<Providers>()("GitHubSettings") {}

export type ProviderRequirements = Layer.Services<ReturnType<typeof providers>>;

/** The User-Agent alchemy sends; GitHub rejects requests without one. */
const USER_AGENT = "alchemy";

const config = (token: Redacted.Redacted<string>, apiBaseUrl: string | undefined): Config => ({
  token,
  apiBaseUrl: apiBaseUrl ?? DEFAULT_API_BASE_URL,
  userAgent: USER_AGENT,
});

/**
 * The GitHub login of the Alchemy profile, as the `Credentials` layer — the
 * same resolution `@alchemy.run/github`'s `fromAuthProvider` builds, on this
 * package's `@distilled.cloud/github` `Credentials` tag.
 */
const fromAuthProvider = () =>
  Layer.effect(
    Credentials,
    Effect.gen(function* () {
      return yield* lazyCredentials<GitHubResolvedCredentials>()(
        GITHUB_AUTH_PROVIDER_NAME,
        (creds) => config(creds.token, creds.baseUrl),
      ).pipe(Effect.map(Effect.orDie));
    }).pipe(Effect.orDie),
  );

/** Credentials provided from outside win; otherwise the GitHub login of the Alchemy profile. */
const providedOrDefault = () =>
  Credentials.pipe(
    Effect.serviceOption,
    Effect.map((provided) =>
      Option.isSome(provided) ? Layer.succeed(Credentials, provided.value) : fromAuthProvider(),
    ),
    Layer.unwrap,
  );

/**
 * The GitHub settings providers, signed in with the same login as
 * `@alchemy.run/github`'s `GitHub.providers()`. Register both side by side.
 */
export const providers = () =>
  Layer.effect(Providers, Provider.collection([ActionsPermissions, SecuritySettings])).pipe(
    Layer.provide(Layer.mergeAll(ActionsPermissionsProvider(), SecuritySettingsProvider())),
    Layer.provideMerge(Layer.succeed(GitHubRetry, DeployRetry.policy)),
    Layer.provideMerge(providedOrDefault()),
    Layer.provideMerge(makeGitHubAuth()),
    Layer.provideMerge(ProfileStoreLive),
    Layer.provideMerge(CredentialsStoreLive),
    Layer.orDie,
  );
