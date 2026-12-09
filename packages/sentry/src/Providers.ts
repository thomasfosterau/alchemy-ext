import { Retry as SentryRetry } from "@distilled.cloud/sentry/Retry";
import { CredentialsStoreLive } from "alchemy/Auth/Credentials";
import { ProfileStoreLive } from "alchemy/Auth/Profile";
import * as DeployRetry from "alchemy/DeployRetry";
import * as Provider from "alchemy/Provider";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import { SentryAuth } from "./AuthProvider.ts";
import { ClientKey, ClientKeyProvider } from "./ClientKey.ts";
import * as Credentials from "./Credentials.ts";
import { Project, ProjectProvider } from "./Project.ts";
import { Team, TeamProvider } from "./Team.ts";

export class Providers extends Provider.ProviderCollection<Providers>()("Sentry") {}

export type ProviderRequirements = Layer.Services<ReturnType<typeof providers>>;

/**
 * Sentry providers and credentials. Wires up the Team, Project and
 * ClientKey resources, and registers the Sentry AuthProvider so
 * `alchemy profile edit` can configure it.
 */
export const providers = () =>
  Layer.effect(Providers, Provider.collection([ClientKey, Project, Team])).pipe(
    Layer.provide(Layer.mergeAll(ClientKeyProvider(), ProjectProvider(), TeamProvider())),
    Layer.provideMerge(Layer.succeed(SentryRetry, DeployRetry.policy)),
    Layer.provideMerge(Credentials.providedOrDefault()),
    Layer.provideMerge(FetchHttpClient.layer),
    Layer.provideMerge(SentryAuth),
    Layer.provideMerge(ProfileStoreLive),
    Layer.provideMerge(CredentialsStoreLive),
    Layer.orDie,
  );
