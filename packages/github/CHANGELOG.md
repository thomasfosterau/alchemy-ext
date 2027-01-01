# @thomasfosterau/alchemy-github

## 0.4.0

### Minor Changes

- [#65](https://github.com/thomasfosterau/alchemy-ext/pull/65) [`e797445`](https://github.com/thomasfosterau/alchemy-ext/commit/e797445e3d79879e27bb5bc4d35118b2e29be396) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Re-export everything in `@alchemy.run/github`, and make `providers()` register its resources along with `SecuritySettings` and `ActionsPermissions`, with the same options (`baseUrl`). Import this package in place of `@alchemy.run/github` and drop that package's `providers()` from the stack; registering both still works. `Providers` is now `@alchemy.run/github`'s collection: this package's own is renamed `SettingsProviders`. State is unaffected.

## 0.3.3

### Patch Changes

- [#54](https://github.com/thomasfosterau/alchemy-ext/pull/54) [`3f6dc8d`](https://github.com/thomasfosterau/alchemy-ext/commit/3f6dc8ddc79f9a34b1b2cdfc337b7e88aacc3083) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Build the default GitHub credentials layer on this package's own `@distilled.cloud/github` `Credentials` tag, so `providers()` no longer leaves a `GithubOpContext` requirement outside the stack's services after the `1.0.0-rc.24` bump.

## 0.3.2

No changes in this release.
