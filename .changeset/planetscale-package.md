---
"@thomasfosterau/alchemy-planetscale": minor
---

New package: `OidcTrust`, a PlanetScale OIDC trust that lets a CI job exchange its OIDC token for a short-lived service token, and `githubEnvironmentConditions`, which builds the conditions that admit one repository's GitHub Environment. It re-exports everything in `@alchemy.run/planetscale`, and `providers()` registers both, so import it in that package's place.
