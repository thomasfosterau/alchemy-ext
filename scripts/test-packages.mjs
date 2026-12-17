// Runs every package's suite, and fails if one passes no tests: a package
// whose cases all skip would otherwise read as green.
import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..", "packages");
let failed = false;
for (const name of readdirSync(root).toSorted()) {
  const cwd = join(root, name);
  console.log(`\n▶ ${name}`);
  const run = spawnSync("bun", ["run", "test"], { cwd, encoding: "utf8" });
  process.stdout.write(run.stdout);
  process.stderr.write(run.stderr);
  const passed = /Tests:.*?(\d+) passed/.exec(run.stdout)?.[1];
  if (run.status !== 0) {
    failed = true;
  } else if (!passed || Number(passed) === 0) {
    console.error(`✗ ${name}: no test passed`);
    failed = true;
  }
}
process.exit(failed ? 1 : 0);
