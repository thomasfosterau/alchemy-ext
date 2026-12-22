import { makeGitHubAuth } from "@alchemy.run/github/AuthProvider";
import { Credentials, fromAuthProvider } from "@alchemy.run/github/Credentials";
import { Retry as GitHubRetry } from "@distilled.cloud/github/Retry";
import { CredentialsStoreLive } from "alchemy/Auth/Credentials";
import { ProfileStoreLive } from "alchemy/Auth/Profile";
import * as DeployRetry from "alchemy/DeployRetry";
import * as Provider from "alchemy/Provider";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { ActionsPermissions, ActionsPermissionsProvider } from "./ActionsPermissions.ts";
import { SecuritySettings, SecuritySettingsProvider } from "./SecuritySettings.ts";

// Not "GitHub", which is `@alchemy.run/github`'s: a stack registers both.
export class Providers extends Provider.ProviderCollection<Providers>()("GitHubSettings") {}

export type ProviderRequirements = Layer.Services<ReturnType<typeof providers>>;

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
