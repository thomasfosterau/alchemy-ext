import { Retry as PostHogRetry } from "@distilled.cloud/posthog/Retry";
import { CredentialsStoreLive } from "alchemy/Auth/Credentials";
import { ProfileStoreLive } from "alchemy/Auth/Profile";
import * as DeployRetry from "alchemy/DeployRetry";
import * as Provider from "alchemy/Provider";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import { PostHogAuth } from "./AuthProvider.ts";
import * as Credentials from "./Credentials.ts";
import { Dashboard, DashboardProvider } from "./Dashboard.ts";
import { FeatureFlag, FeatureFlagProvider } from "./FeatureFlag.ts";
import { Project, ProjectProvider } from "./Project.ts";
import { Survey, SurveyProvider } from "./Survey.ts";

export class Providers extends Provider.ProviderCollection<Providers>()("PostHog") {}

export type ProviderRequirements = Layer.Services<ReturnType<typeof providers>>;

/**
 * PostHog providers and credentials. Wires up the Project, FeatureFlag,
 * Dashboard and Survey resources, and registers the PostHog AuthProvider so
 * `alchemy profile edit` can configure it.
 */
export const providers = () =>
  Layer.effect(Providers, Provider.collection([Dashboard, FeatureFlag, Project, Survey])).pipe(
    Layer.provide(
      Layer.mergeAll(
        DashboardProvider(),
        FeatureFlagProvider(),
        ProjectProvider(),
        SurveyProvider(),
      ),
    ),
    Layer.provideMerge(Layer.succeed(PostHogRetry, DeployRetry.policy)),
    Layer.provideMerge(Credentials.providedOrDefault()),
    Layer.provideMerge(FetchHttpClient.layer),
    Layer.provideMerge(PostHogAuth),
    Layer.provideMerge(ProfileStoreLive),
    Layer.provideMerge(CredentialsStoreLive),
    Layer.orDie,
  );
