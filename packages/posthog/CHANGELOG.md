# @thomasfosterau/alchemy-posthog

## 0.4.0

No changes in this release.

## 0.3.3

No changes in this release.

## 0.3.2

### Patch Changes

- [#44](https://github.com/thomasfosterau/alchemy-ext/pull/44) [`383068a`](https://github.com/thomasfosterau/alchemy-ext/commit/383068a3f5c65b7a99f063094f1e20da92f3016d) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Add `ProjectTokens`, which resets and rotates a project's tokens. Removing a value nested inside a managed prop now updates PostHog, secret props stay redacted with rotation detected by HMAC, and tags compare as PostHog stores them.
