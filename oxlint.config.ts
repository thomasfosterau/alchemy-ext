import { defineConfig, type OxlintConfig } from "oxlint";

// A subset of alchemy-run/alchemy's oxlint.config.ts.
export default defineConfig({
  plugins: ["import", "typescript", "node", "unicorn", "oxc"],
  ignorePatterns: ["**/lib/**"],
  rules: {
    "no-unused-vars": [
      "error",
      { argsIgnorePattern: "^_", varsIgnorePattern: "^_", caughtErrorsIgnorePattern: "^_" },
    ],
    "no-useless-escape": "error",
    // `Effect.fn(function* () { ... })` bodies often return without yielding.
    "require-yield": "off",
  },
} satisfies OxlintConfig);
