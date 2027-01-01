import { PlanetscaleAuth } from "@alchemy.run/planetscale/AuthProvider";
import { Retry as PlanetscaleRetry } from "@distilled.cloud/planetscale/Retry";
import { CredentialsStoreLive } from "alchemy/Auth/Credentials";
import { ProfileStoreLive } from "alchemy/Auth/Profile";
import * as DeployRetry from "alchemy/DeployRetry";
import * as Provider from "alchemy/Provider";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Credentials from "./Credentials.ts";
import { OidcTrust, OidcTrustProvider } from "./OidcTrust.ts";

/** Its name is a state key shared with stacks that predate this package: never rename it. */
export class Providers extends Provider.ProviderCollection<Providers>()("PlanetscaleManagement") {}

export type ProviderRequirements = Layer.Services<ReturnType<typeof providers>>;

/**
 * The PlanetScale OIDC trust provider, signed in with the same login as
 * `@alchemy.run/planetscale`'s `Planetscale.providers()`. Register both side
 * by side.
 */
export const providers = () =>
  Layer.effect(Providers, Provider.collection([OidcTrust])).pipe(
    Layer.provide(OidcTrustProvider()),
    Layer.provideMerge(Layer.succeed(PlanetscaleRetry, DeployRetry.policy)),
    Layer.provideMerge(Credentials.providedOrDefault()),
    Layer.provideMerge(FetchHttpClient.layer),
    Layer.provideMerge(PlanetscaleAuth),
    Layer.provideMerge(ProfileStoreLive),
    Layer.provideMerge(CredentialsStoreLive),
    Layer.orDie,
  );
