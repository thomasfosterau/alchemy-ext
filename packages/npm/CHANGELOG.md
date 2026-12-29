# @thomasfosterau/alchemy-npm

## 0.3.3

### Patch Changes

- [#54](https://github.com/thomasfosterau/alchemy-ext/pull/54) [`3f6dc8d`](https://github.com/thomasfosterau/alchemy-ext/commit/3f6dc8ddc79f9a34b1b2cdfc337b7e88aacc3083) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Pass the token to delete as a `Redacted<string>`, matching `@distilled.cloud/npm` `1.0.0-rc.24`'s `DeleteTokenRequest`.

## 0.3.2

### Patch Changes

- [#44](https://github.com/thomasfosterau/alchemy-ext/pull/44) [`383068a`](https://github.com/thomasfosterau/alchemy-ext/commit/383068a3f5c65b7a99f063094f1e20da92f3016d) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Check registry responses against typed schemas, so an unexpected packument fails with a typed error. Read `NPM_OTP` and `NPM_PASSWORD` as redacted config, and let concurrent operations share one prompt.
