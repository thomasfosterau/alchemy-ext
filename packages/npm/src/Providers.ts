import { Retry as NpmRetry } from "@distilled.cloud/npm/Retry";
import { CredentialsStoreLive } from "alchemy/Auth/Credentials";
import { ProfileStoreLive } from "alchemy/Auth/Profile";
import * as DeployRetry from "alchemy/DeployRetry";
import * as Provider from "alchemy/Provider";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { AccessToken, AccessTokenProvider } from "./AccessToken.ts";
import { NpmAuth } from "./AuthProvider.ts";
import * as Credentials from "./Credentials.ts";
import { DistTag, DistTagProvider } from "./DistTag.ts";
import { OrgMember, OrgMemberProvider } from "./OrgMember.ts";
import { NpmOtp, NpmOtpLive } from "./Otp.ts";
import { PackageAccess, PackageAccessProvider } from "./PackageAccess.ts";
import { PackageDeprecation, PackageDeprecationProvider } from "./PackageDeprecation.ts";
import { PackageOwner, PackageOwnerProvider } from "./PackageOwner.ts";
import { NpmPassword, NpmPasswordLive } from "./Password.ts";
import { Team, TeamProvider } from "./Team.ts";
import { TeamMember, TeamMemberProvider } from "./TeamMember.ts";
import { TeamPackageAccess, TeamPackageAccessProvider } from "./TeamPackageAccess.ts";
import { TrustedPublisher, TrustedPublisherProvider } from "./TrustedPublisher.ts";

export class Providers extends Provider.ProviderCollection<Providers>()("NPM") {}

export type ProviderRequirements = Layer.Services<ReturnType<typeof providers>>;

/**
 * An {@link NpmOtp} provided from outside wins (e.g. `Otp.fromCode`),
 * otherwise {@link NpmOtpLive}.
 */
const otpProvidedOrDefault = () =>
  NpmOtp.pipe(
    Effect.serviceOption,
    Effect.map((provided) =>
      Option.isSome(provided) ? Layer.succeed(NpmOtp, provided.value) : NpmOtpLive,
    ),
    Layer.unwrap,
  );

/**
 * An {@link NpmPassword} provided from outside wins (e.g.
 * `Password.fromPassword`), otherwise {@link NpmPasswordLive}.
 */
const passwordProvidedOrDefault = () =>
  NpmPassword.pipe(
    Effect.serviceOption,
    Effect.map((provided) =>
      Option.isSome(provided) ? Layer.succeed(NpmPassword, provided.value) : NpmPasswordLive,
    ),
    Layer.unwrap,
  );

/**
 * npm providers and credentials. Wires up every npm resource, one-time
 * password and account password prompting, and registers the npm AuthProvider so `alchemy profile edit`
 * can configure it.
 */
export const providers = () =>
  Layer.effect(
    Providers,
    Provider.collection([
      AccessToken,
      DistTag,
      OrgMember,
      PackageAccess,
      PackageDeprecation,
      PackageOwner,
      Team,
      TeamMember,
      TeamPackageAccess,
      TrustedPublisher,
    ]),
  ).pipe(
    Layer.provide(
      Layer.mergeAll(
        AccessTokenProvider(),
        DistTagProvider(),
        OrgMemberProvider(),
        PackageAccessProvider(),
        PackageDeprecationProvider(),
        PackageOwnerProvider(),
        TeamProvider(),
        TeamMemberProvider(),
        TeamPackageAccessProvider(),
        TrustedPublisherProvider(),
      ),
    ),
    Layer.provideMerge(otpProvidedOrDefault()),
    Layer.provideMerge(passwordProvidedOrDefault()),
    Layer.provideMerge(Layer.succeed(NpmRetry, DeployRetry.policy)),
    Layer.provideMerge(Credentials.providedOrDefault()),
    Layer.provideMerge(FetchHttpClient.layer),
    Layer.provideMerge(NpmAuth),
    Layer.provideMerge(ProfileStoreLive),
    Layer.provideMerge(CredentialsStoreLive),
    Layer.orDie,
  );
