# @thomasfosterau/alchemy-planetscale

## 0.4.0

### Minor Changes

- [#64](https://github.com/thomasfosterau/alchemy-ext/pull/64) [`258ee94`](https://github.com/thomasfosterau/alchemy-ext/commit/258ee94985afed2c5f5c9c4b1572a45af19ebb2d) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - New package: `OidcTrust`, a PlanetScale OIDC trust that lets a CI job exchange its OIDC token for a short-lived service token, and `githubEnvironmentConditions`, which builds the conditions that admit one repository's GitHub Environment. It re-exports everything in `@alchemy.run/planetscale`, and `providers()` registers both, so import it in that package's place.
