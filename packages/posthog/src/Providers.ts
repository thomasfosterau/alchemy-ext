import { Retry as PostHogRetry } from "@distilled.cloud/posthog/Retry";
import { CredentialsStoreLive } from "alchemy/Auth/Credentials";
import { ProfileStoreLive } from "alchemy/Auth/Profile";
import * as DeployRetry from "alchemy/DeployRetry";
import * as Provider from "alchemy/Provider";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import { Action, ActionProvider } from "./Action.ts";
import { Annotation, AnnotationProvider } from "./Annotation.ts";
import { PostHogAuth } from "./AuthProvider.ts";
import { BatchExport, BatchExportProvider } from "./BatchExport.ts";
import { Cohort, CohortProvider } from "./Cohort.ts";
import * as Credentials from "./Credentials.ts";
import { Dashboard, DashboardProvider } from "./Dashboard.ts";
import { EarlyAccessFeature, EarlyAccessFeatureProvider } from "./EarlyAccessFeature.ts";
import { Endpoint, EndpointProvider } from "./Endpoint.ts";
import { Experiment, ExperimentProvider } from "./Experiment.ts";
import { FeatureFlag, FeatureFlagProvider } from "./FeatureFlag.ts";
import { HogFunction, HogFunctionProvider } from "./HogFunction.ts";
import { Insight, InsightProvider } from "./Insight.ts";
import { Project, ProjectProvider } from "./Project.ts";
import { ProjectSecretApiKey, ProjectSecretApiKeyProvider } from "./ProjectSecretApiKey.ts";
import { ProjectTokens, ProjectTokensProvider } from "./ProjectTokens.ts";
import { ReverseProxy, ReverseProxyProvider } from "./ReverseProxy.ts";
import { Survey, SurveyProvider } from "./Survey.ts";
import { WarehouseView, WarehouseViewProvider } from "./WarehouseView.ts";

export class Providers extends Provider.ProviderCollection<Providers>()("PostHog") {}

export type ProviderRequirements = Layer.Services<ReturnType<typeof providers>>;

/**
 * PostHog providers and credentials. Wires up every PostHog resource, and
 * registers the PostHog AuthProvider so `alchemy profile edit` can
 * configure it.
 */
export const providers = () =>
  Layer.effect(
    Providers,
    Provider.collection([
      Action,
      Annotation,
      BatchExport,
      Cohort,
      Dashboard,
      EarlyAccessFeature,
      Endpoint,
      Experiment,
      FeatureFlag,
      HogFunction,
      Insight,
      Project,
      ProjectSecretApiKey,
      ProjectTokens,
      ReverseProxy,
      Survey,
      WarehouseView,
    ]),
  ).pipe(
    Layer.provide(
      Layer.mergeAll(
        ActionProvider(),
        AnnotationProvider(),
        BatchExportProvider(),
        CohortProvider(),
        DashboardProvider(),
        EarlyAccessFeatureProvider(),
        EndpointProvider(),
        ExperimentProvider(),
        FeatureFlagProvider(),
        HogFunctionProvider(),
        InsightProvider(),
        ProjectProvider(),
        ProjectSecretApiKeyProvider(),
        ProjectTokensProvider(),
        ReverseProxyProvider(),
        SurveyProvider(),
        WarehouseViewProvider(),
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
