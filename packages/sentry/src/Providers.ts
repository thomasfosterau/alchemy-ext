import { Retry as SentryRetry } from "@distilled.cloud/sentry/Retry";
import { CredentialsStoreLive } from "alchemy/Auth/Credentials";
import { ProfileStoreLive } from "alchemy/Auth/Profile";
import * as DeployRetry from "alchemy/DeployRetry";
import * as Provider from "alchemy/Provider";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import { Alert, AlertProvider } from "./Alert.ts";
import { SentryAuth } from "./AuthProvider.ts";
import { ClientKey, ClientKeyProvider } from "./ClientKey.ts";
import * as Credentials from "./Credentials.ts";
import { CronMonitor, CronMonitorProvider } from "./CronMonitor.ts";
import { Dashboard, DashboardProvider } from "./Dashboard.ts";
import { InboundFilter, InboundFilterProvider } from "./InboundFilter.ts";
import { Member, MemberProvider } from "./Member.ts";
import { MetricMonitor, MetricMonitorProvider } from "./MetricMonitor.ts";
import { Project, ProjectProvider } from "./Project.ts";
import { ProjectOwnership, ProjectOwnershipProvider } from "./ProjectOwnership.ts";
import { ServiceHook, ServiceHookProvider } from "./ServiceHook.ts";
import { Team, TeamProvider } from "./Team.ts";
import { TeamMembership, TeamMembershipProvider } from "./TeamMembership.ts";

export class Providers extends Provider.ProviderCollection<Providers>()("Sentry") {}

export type ProviderRequirements = Layer.Services<ReturnType<typeof providers>>;

/**
 * Sentry providers and credentials. Wires up every Sentry resource, and
 * registers the Sentry AuthProvider so `alchemy profile edit` can
 * configure it.
 */
export const providers = () =>
  Layer.effect(
    Providers,
    Provider.collection([
      Alert,
      ClientKey,
      CronMonitor,
      Dashboard,
      InboundFilter,
      Member,
      MetricMonitor,
      Project,
      ProjectOwnership,
      ServiceHook,
      Team,
      TeamMembership,
    ]),
  ).pipe(
    Layer.provide(
      Layer.mergeAll(
        AlertProvider(),
        ClientKeyProvider(),
        CronMonitorProvider(),
        DashboardProvider(),
        InboundFilterProvider(),
        MemberProvider(),
        MetricMonitorProvider(),
        ProjectProvider(),
        ProjectOwnershipProvider(),
        ServiceHookProvider(),
        TeamProvider(),
        TeamMembershipProvider(),
      ),
    ),
    Layer.provideMerge(Layer.succeed(SentryRetry, DeployRetry.policy)),
    Layer.provideMerge(Credentials.providedOrDefault()),
    Layer.provideMerge(FetchHttpClient.layer),
    Layer.provideMerge(SentryAuth),
    Layer.provideMerge(ProfileStoreLive),
    Layer.provideMerge(CredentialsStoreLive),
    Layer.orDie,
  );
