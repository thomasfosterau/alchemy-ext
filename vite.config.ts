import { defineConfig } from "vite-plus";

// One config for the Vite+ toolchain (`vp check`, `vp fmt`, `vp lint`,
// `vp run`, `vp staged`). The packages themselves keep upstream Alchemy's
// per-package scripts (`tsc -b`, `alchemy-test`), so they move into
// alchemy-run/alchemy unchanged.
export default defineConfig({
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
    ignorePatterns: ["**/lib/**", ".alchemy/**"],
    rules: {
      "no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_", caughtErrorsIgnorePattern: "^_" },
      ],
      "no-useless-escape": "error",
      // `Effect.fn(function* () { ... })` bodies often return without yielding.
      "require-yield": "off",
    },
    options: { typeAware: true, typeCheck: true },
  },
  staged: {
    "*": "vp check --fix",
  },
});
