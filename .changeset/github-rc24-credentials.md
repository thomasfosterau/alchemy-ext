---
"@thomasfosterau/alchemy-github": patch
---

Build the default GitHub credentials layer on this package's own `@distilled.cloud/github` `Credentials` tag, so `providers()` no longer leaves a `GithubOpContext` requirement outside the stack's services after the `1.0.0-rc.24` bump.
