import { defineConfig } from "vite-plus";

// One config for the Vite+ toolchain (`vp check`, `vp fmt`, `vp lint`,
// `vp test`, `vp run`, `vp staged`). The packages themselves keep upstream
// Alchemy's build script (`tsc -b`) and have no Vite+ dependency.
export default defineConfig({
  run: {
    tasks: {
      // Everything CI runs, in order; the workflow runs exactly this. Offline
      // files are selected explicitly; live suites have a separate workflow.
      ci: {
        command: "vp check --deny-warnings && vp run -r build && node scripts/test-packages.mjs",
        cache: false,
      },
      // The Release workflow's version PR: bumps versions and changelogs.
      "changeset:version": {
        command: "changeset version && vp fmt && pnpm install --lockfile-only",
        cache: false,
      },
      // The Release workflow's `build` job: packs each public package whose
      // version isn't on npm into `release/`. It publishes nothing, so it is
      // also the dry run.
      "release:pack": {
        command: "vp run -r build && node scripts/release.ts pack",
        cache: false,
      },
    },
  },
  // Vitest on Node, through `@alchemy.run/test/Vitest`.
  test: {
    include: ["packages/*/test/**/*.test.ts"],
    // `alchemy-test`'s default, for deploys against an API.
    testTimeout: 120_000,
    silent: "passed-only",
  },
  // Oxfmt, matching upstream Alchemy's formatter settings.
  fmt: {
    semi: true,
    singleQuote: false,
    tabWidth: 2,
    useTabs: false,
    printWidth: 100,
    endOfLine: "lf",
    trailingComma: "all",
    ternaries: true,
    sortPackageJson: true,
    insertFinalNewline: true,
    embeddedLanguageFormatting: "auto",
    sortImports: {
      newlinesBetween: false,
    },
    ignorePatterns: ["**/lib/**", "**/*.md", "pnpm-lock.yaml", ".alchemy/**"],
  },
  // Oxlint: a subset of alchemy-run/alchemy's oxlint.config.ts.
  lint: {
    plugins: ["import", "typescript", "node", "unicorn", "oxc"],
    // Not upstream's: this file stays here, so the stricter set does not
    // move with the packages.
    categories: { correctness: "error", suspicious: "error" },
    ignorePatterns: ["**/lib/**", ".alchemy/**"],
    rules: {
      "no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_", caughtErrorsIgnorePattern: "^_" },
      ],
      "no-useless-escape": "error",
      // `Effect.fn(function* () { ... })` bodies often return without yielding.
      "require-yield": "off",
      // Upstream Alchemy's style, which these packages keep so they can move
      // there unchanged: helpers defined inside `Effect.gen` bodies, explicit
      // type arguments on Effect constructors, casts at the edge of untyped
      // vendor responses, `_tag`-style names, in-place sorts of fresh arrays,
      // and handlers that return only on some branches of a `Match`.
      "unicorn/consistent-function-scoping": "off",
      "typescript/no-unsafe-type-assertion": "off",
      "unicorn/no-array-sort": "off",
      "typescript/no-unnecessary-type-arguments": "off",
      "eslint/no-underscore-dangle": "off",
      "typescript/consistent-return": "off",
    },
    options: { typeAware: true, typeCheck: true },
  },
  staged: {
    "*": "vp check --fix",
  },
});
