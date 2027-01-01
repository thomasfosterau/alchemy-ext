import * as Planetscale from "@alchemy.run/planetscale";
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
export class ManagementProviders extends Provider.ProviderCollection<ManagementProviders>()(
  "PlanetscaleManagement",
) {}

export type ProviderRequirements = Layer.Services<ReturnType<typeof providers>>;

const managementProviders = () =>
  Layer.effect(ManagementProviders, Provider.collection([OidcTrust])).pipe(
    Layer.provide(OidcTrustProvider()),
    Layer.provideMerge(Layer.succeed(PlanetscaleRetry, DeployRetry.policy)),
    Layer.provideMerge(Credentials.providedOrDefault()),
    Layer.provideMerge(FetchHttpClient.layer),
    Layer.provideMerge(PlanetscaleAuth),
    Layer.provideMerge(ProfileStoreLive),
    Layer.provideMerge(CredentialsStoreLive),
    Layer.orDie,
  );

type Merged = ReturnType<typeof managementProviders | typeof Planetscale.providers>;

/**
 * Every provider of `@alchemy.run/planetscale` and this package's, on one
 * login. Use it in place of `@alchemy.run/planetscale`'s `providers()`.
 */
// Annotated through `Merged`: the inferred type names upstream's own copy of
// the Distilled SDK, which a declaration file here can't.
export const providers = (): Layer.Layer<Layer.Success<Merged>, never, Layer.Services<Merged>> =>
  // Ours last: resources call the API with the `Credentials` merged last, and
  // ours are the ones that let a `Credentials` layer provided by the stack win.
  Layer.mergeAll(Planetscale.providers(), managementProviders());
