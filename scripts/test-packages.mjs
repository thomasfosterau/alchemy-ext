import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = join(import.meta.dirname, "..", "packages");
const suites = {
  doppler: {
    offline: ["test/Offline.test.ts"],
    // None yet: it would need a throwaway workplace, on a plan with identities.
    live: [],
    env: {},
  },
  github: {
    offline: ["test/Offline.test.ts"],
    // None yet: it would need a throwaway repository and an admin token for it.
    live: [],
    env: {},
  },
  npm: {
    offline: ["test/Offline.test.ts", "test/Providers.test.ts"],
    live: ["test/NPM.test.ts"],
    env: {
      NPM_TOKEN: true,
      NPM_OTP_SECRET: true,
      NPM_PASSWORD: true,
      NPM_TEST_PACKAGE: true,
      NPM_TEST_ORG: true,
      NPM_TEST_TEAM: true,
      NPM_TEST_USER: true,
      NPM_TEST_INVITEE: true,
      NPM_TEST_TOKENS: "1",
    },
  },
  planetscale: {
    offline: ["test/Offline.test.ts"],
    // None yet: it would need a throwaway organization.
    live: [],
    env: {},
  },
  posthog: {
    offline: ["test/Offline.test.ts"],
    live: ["test/PostHog.test.ts", "test/Resources.test.ts"],
    env: {
      POSTHOG_API_KEY: true,
      POSTHOG_TEST_PROJECT_ID: true,
      POSTHOG_TEST_CREATE_PROJECTS: "1",
    },
  },
  sentry: {
    offline: ["test/Offline.test.ts"],
    live: ["test/Sentry.test.ts"],
    env: {
      SENTRY_AUTH_TOKEN: true,
      SENTRY_TEST_ORG: true,
      SENTRY_TEST_INVITE_EMAIL: true,
    },
  },
};

const args = process.argv.slice(2);
if (args.length > 1 || (args.length === 1 && args[0] !== "--live")) {
  console.error("Usage: node scripts/test-packages.mjs [--live]");
  process.exit(2);
}
const live = args[0] === "--live";
const names = readdirSync(root).toSorted();
const unconfigured = names.filter((name) => !Object.hasOwn(suites, name));
if (unconfigured.length > 0) {
  console.error(`✗ no test suite configured for: ${unconfigured.join(", ")}`);
  process.exit(1);
}

if (live) {
  const missing = [];
  for (const name of names) {
    for (const [variable, expected] of Object.entries(suites[name].env)) {
      const value = process.env[variable];
      if (!value || (expected !== true && value !== expected)) {
        missing.push(`${name}: ${variable}${expected === true ? "" : `=${expected}`}`);
      }
    }
  }
  if (missing.length > 0) {
    console.error(`✗ missing required live test configuration:\n${missing.join("\n")}`);
    process.exit(1);
  }
}

const selected = names.map((name) => ({
  name,
  files: suites[name][live ? "live" : "offline"].map((file) => join(root, name, file)),
}));
const report = join(mkdtempSync(join(tmpdir(), "test-packages-")), "report.json");
const run = spawnSync(
  "vp",
  [
    "test",
    "run",
    "--reporter=default",
    "--reporter=json",
    `--outputFile.json=${report}`,
    // Live files share their sandbox accounts.
    ...(live ? ["--no-file-parallelism"] : []),
    ...selected.flatMap(({ files }) => files),
  ],
  { cwd: join(root, ".."), stdio: "inherit" },
);
if (run.error || !existsSync(report)) {
  console.error(`✗ the test run wrote no report${run.error ? `: ${run.error.message}` : ""}`);
  process.exit(1);
}

let failed = run.status !== 0;
const { testResults } = JSON.parse(readFileSync(report, "utf8"));
for (const { name, files } of selected) {
  if (live && files.length === 0) {
    console.log(`- ${name}: no live suite`);
    continue;
  }
  const statuses = testResults
    .filter((result) => files.includes(result.name))
    .flatMap((result) => result.assertionResults.map(({ status }) => status));
  const passed = statuses.filter((status) => status === "passed").length;
  if (passed === 0) {
    console.error(`✗ ${name}: no test passed`);
    failed = true;
  } else if (passed < statuses.length) {
    console.error(
      `✗ ${name}: ${statuses.length - passed} of ${statuses.length} tests did not pass`,
    );
    failed = true;
  } else {
    console.log(`✓ ${name}: ${passed} passed`);
  }
}
process.exit(failed ? 1 : 0);
