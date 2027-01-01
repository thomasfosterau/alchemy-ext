---
"@thomasfosterau/alchemy-npm": minor
---

`TrustedPublisher` creates a package that doesn't exist yet by publishing an empty `0.0.0` (turn it off with `initialRelease: false`), accepts the `createStagedPackage` permission npm now adds to every trusted publisher instead of failing with `TrustedPublisherNotReturned`, and renews a trusted publisher that npm expired before the package's first release.
