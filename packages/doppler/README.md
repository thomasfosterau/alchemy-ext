# @thomasfosterau/alchemy-doppler

[Doppler](https://www.doppler.com) for [Alchemy](https://alchemy.run): everything in [`@alchemy.run/doppler`](https://www.npmjs.com/package/@alchemy.run/doppler), re-exported, which reads a stack's secrets from Doppler, plus resources that declare the Doppler project itself: environments, configs, secrets, service accounts and their OIDC identities. Import this package in its place.

```sh
npm install alchemy @alchemy.run/doppler @thomasfosterau/alchemy-doppler effect
```

```typescript
import * as Doppler from "@thomasfosterau/alchemy-doppler";
import { adopt } from "alchemy/AdoptPolicy";

// secrets: [Doppler.Secrets({ project: "api", config: "staging" })]
// providers: Doppler.providers()
const project = yield* Doppler.Project("Project", { name: "api" });
const staging = yield* Doppler.Environment("Staging", {
  project: project.slug,
  slug: "staging",
  name: "Staging",
});
const account = yield* Doppler.ServiceAccount("Deploy", {
  name: "api-staging",
  workplaceRole: "no_access",
});
yield* Doppler.ProjectMember("DeployAccess", {
  project: project.slug,
  type: "service_account",
  slug: account.slug,
  role: "viewer",
  environments: [staging.slug],
});
// What CI names in DOPPLER_IDENTITY_ID.
const identity = yield* Doppler.ServiceAccountIdentity("DeployIdentity", {
  serviceAccount: account.slug,
  name: "github-actions",
  claimsType: "exact",
  claims: {
    aud: ["https://github.com/acme"],
    sub: ["repo:acme/api:environment:staging"],
  },
  ttlSeconds: 1800,
});
```

What this package adds:

| Resource | Notes |
| --- | --- |
| `Doppler.Project` | Found by name, which is also its slug. Renaming it replaces it, with everything in it. |
| `Doppler.Environment` | Doppler creates and deletes its root config along with it. |
| `Doppler.Config` | A root or branch config, with its inheritance. A root config always exists already, so declare it with `adopt(true)`; destroying it leaves it to its environment. The order of `inherits` decides which config wins, so reordering it is a change. |
| `Doppler.Secret` | One secret, for a value the stack mints. See [Secret values](#secret-values). |
| `Doppler.ServiceAccount` | Found by name. |
| `Doppler.ServiceAccountIdentity` | An OIDC identity on a service account. Needs a Team or Enterprise workplace. `discoveryUrl` defaults to GitHub Actions; give an issuer without its `.well-known` path, which Doppler refuses. Reordering a claim's values changes nothing. |
| `Doppler.ProjectMember` | A member's role and environments in a project. Reordering the environments changes nothing. |

Doppler has no tags to prove what a stack made, so a resource that exists before the stack declares it is only taken over with `adopt(true)`.

## Secret values

`Secret`'s `value` is a `Redacted` prop and never an attribute: nothing read from Doppler is stored, whether the stack creates, updates or adopts the secret. Alchemy does keep every resource's props in state, and encrypts `Redacted` values there only when the state store has encryption turned on (`StateEncryption`), so turn it on. A value changed in Doppler by hand is not noticed until the value in the stack changes too.

## Credentials

The same login as `Doppler.Secrets`: `alchemy profile edit --add Doppler`, or in CI `DOPPLER_TOKEN`, or `DOPPLER_IDENTITY_ID` with the platform's OIDC token. A service token reads one config and can't manage a workplace: use a login, a personal token or a service account token whose role can manage the projects and service accounts the stack declares.

## Moving from a local copy

The resource types (`Doppler.Project` and the rest) and the provider collection name, `DopplerManagement`, are the keys alchemy's state uses. They won't change, so a stack that declared the same types from its own copy keeps its state.

## Tests

`pnpm test` runs the offline suite against an in-memory stand-in for the API. There is no live suite yet: it would need a throwaway workplace, on a plan with identities.
