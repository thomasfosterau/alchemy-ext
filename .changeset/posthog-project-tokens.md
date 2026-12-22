---
"@thomasfosterau/alchemy-posthog": patch
---

Add `ProjectTokens`, which resets and rotates a project's tokens. Removing a value nested inside a managed prop now updates PostHog, secret props stay redacted with rotation detected by HMAC, and tags compare as PostHog stores them.
