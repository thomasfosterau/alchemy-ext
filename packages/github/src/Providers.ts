import * as GitHub from "@alchemy.run/github";
import {
  GITHUB_AUTH_PROVIDER_NAME,
  type GitHubResolvedCredentials,
  makeGitHubAuth,
} from "@alchemy.run/github/AuthProvider";
import { normalizeGitHubBaseUrl } from "@alchemy.run/github/BaseUrl";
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

// Not "GitHub", which is `@alchemy.run/github`'s: `providers()` registers both.
export class SettingsProviders extends Provider.ProviderCollection<SettingsProviders>()(
  "GitHubSettings",
) {}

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
const fromAuthProvider = (options?: GitHub.ProvidersOptions) =>
  Layer.effect(
    Credentials,
    Effect.gen(function* () {
      const pinned =
        options?.baseUrl !== undefined
          ? { baseUrl: yield* normalizeGitHubBaseUrl(options.baseUrl) }
          : undefined;
      return yield* lazyCredentials<GitHubResolvedCredentials>()(
        GITHUB_AUTH_PROVIDER_NAME,
        (creds) => config(creds.token, (pinned ?? creds).baseUrl),
      ).pipe(Effect.map(Effect.orDie));
    }).pipe(Effect.orDie),
  );

/** Credentials provided from outside win; otherwise the GitHub login of the Alchemy profile. */
const providedOrDefault = (options?: GitHub.ProvidersOptions) =>
  Credentials.pipe(
    Effect.serviceOption,
    Effect.map((provided) =>
      Option.isSome(provided)
        ? Layer.succeed(Credentials, provided.value)
        : fromAuthProvider(options),
    ),
    Layer.unwrap,
  );

const settingsProviders = (options?: GitHub.ProvidersOptions) =>
  Layer.effect(SettingsProviders, Provider.collection([ActionsPermissions, SecuritySettings])).pipe(
    Layer.provide(Layer.mergeAll(ActionsPermissionsProvider(), SecuritySettingsProvider())),
    Layer.provideMerge(Layer.succeed(GitHubRetry, DeployRetry.policy)),
    Layer.provideMerge(providedOrDefault(options)),
    Layer.provideMerge(makeGitHubAuth(options)),
    Layer.provideMerge(ProfileStoreLive),
    Layer.provideMerge(CredentialsStoreLive),
    Layer.orDie,
  );

type Merged = ReturnType<typeof settingsProviders | typeof GitHub.providers>;

/**
 * Every provider of `@alchemy.run/github` and this package's, on one login.
 * Use it in place of `@alchemy.run/github`'s `providers()`; it takes the same
 * options.
 */
// Annotated through `Merged`: the inferred type names upstream's own copy of
// the Distilled SDK, which a declaration file here can't.
export const providers = (
  options?: GitHub.ProvidersOptions,
): Layer.Layer<Layer.Success<Merged>, never, Layer.Services<Merged>> =>
  // Ours last: resources call the API with the `Credentials` merged last, and
  // ours are the ones that let a `Credentials` layer provided by the stack win.
  Layer.mergeAll(GitHub.providers(options), settingsProviders(options));
