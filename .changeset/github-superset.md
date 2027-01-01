---
"@thomasfosterau/alchemy-github": minor
---

Re-export everything in `@alchemy.run/github`, and make `providers()` register its resources along with `SecuritySettings` and `ActionsPermissions`, with the same options (`baseUrl`). Import this package in place of `@alchemy.run/github` and drop that package's `providers()` from the stack; registering both still works. `Providers` is now `@alchemy.run/github`'s collection: this package's own is renamed `SettingsProviders`. State is unaffected.
