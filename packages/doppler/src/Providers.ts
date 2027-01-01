import { DopplerAuth } from "@alchemy.run/doppler";
import { Retry as DopplerRetry } from "@distilled.cloud/doppler/Retry";
import { CredentialsStoreLive } from "alchemy/Auth/Credentials";
import { ProfileStoreLive } from "alchemy/Auth/Profile";
import * as DeployRetry from "alchemy/DeployRetry";
import * as Provider from "alchemy/Provider";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import { Config, ConfigProvider } from "./Config.ts";
import * as Credentials from "./Credentials.ts";
import { Environment, EnvironmentProvider } from "./Environment.ts";
import { Project, ProjectProvider } from "./Project.ts";
import { ProjectMember, ProjectMemberProvider } from "./ProjectMember.ts";
import { Secret, SecretProvider } from "./Secret.ts";
import { ServiceAccount, ServiceAccountProvider } from "./ServiceAccount.ts";
import {
  ServiceAccountIdentity,
  ServiceAccountIdentityProvider,
} from "./ServiceAccountIdentity.ts";

/** Its name is a state key shared with stacks that predate this package: never rename it. */
export class Providers extends Provider.ProviderCollection<Providers>()("DopplerManagement") {}

export type ProviderRequirements = Layer.Services<ReturnType<typeof providers>>;

/**
 * The Doppler resource providers, signed in with the same login as
 * `@alchemy.run/doppler`'s `Doppler.Secrets`.
 */
export const providers = () =>
  Layer.effect(
    Providers,
    Provider.collection([
      Config,
      Environment,
      Project,
      ProjectMember,
      Secret,
      ServiceAccount,
      ServiceAccountIdentity,
    ]),
  ).pipe(
    Layer.provide(
      Layer.mergeAll(
        ConfigProvider(),
        EnvironmentProvider(),
        ProjectProvider(),
        ProjectMemberProvider(),
        SecretProvider(),
        ServiceAccountProvider(),
        ServiceAccountIdentityProvider(),
      ),
    ),
    Layer.provideMerge(Layer.succeed(DopplerRetry, DeployRetry.policy)),
    Layer.provideMerge(Credentials.providedOrDefault()),
    Layer.provideMerge(FetchHttpClient.layer),
    Layer.provideMerge(DopplerAuth),
    Layer.provideMerge(ProfileStoreLive),
    Layer.provideMerge(CredentialsStoreLive),
    Layer.orDie,
  );
