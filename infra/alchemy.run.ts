import { readdirSync, readFileSync } from "node:fs";
import * as NPM from "@thomasfosterau/alchemy-npm";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";

// The npm side of this repository, managed with our own npm provider.
//
// Every public package in `packages/` gets:
// - a trusted publisher, so `.github/workflows/release.yml` publishes it
//   from GitHub Actions with OIDC instead of a long-lived token;
// - publishing that requires 2FA and refuses tokens that bypass it, npm's
//   recommended setting once trusted publishing is in place;
// - read-write access for the `alchemy-maintainers` team.
//
// A trusted publisher can only be added to a package that already exists, so
// `NPM.TrustedPublisher` publishes an empty 0.0.0 of a new one first. The
// other resources take the package name from it, to run after that.

/** npm organization that owns the `@thomasfosterau` scope. */
const ORG = "thomasfosterau";

/** GitHub repository, workflow and environment allowed to publish. */
const PUBLISHER = {
  type: "github",
  repository: "thomasfosterau/alchemy-ext",
  workflow: "release.yml",
  environment: "release",
} as const;

/** npm users on the maintainers team. They must already be in the organization. */
const MAINTAINERS = ["thomasfosterau"];

interface WorkspacePackage {
  /** Directory under `packages/`, e.g. `posthog`. */
  readonly dir: string;
  /** npm name, e.g. `@thomasfosterau/alchemy-posthog`. */
  readonly name: string;
}

/** The public packages in `packages/`, read when the stack is evaluated. */
const workspacePackages = (): WorkspacePackage[] => {
  const root = new URL("../packages/", import.meta.url);
  return readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .flatMap((entry) => {
      const manifest = JSON.parse(
        readFileSync(new URL(`${entry.name}/package.json`, root), "utf8"),
      ) as { name?: string; private?: boolean };
      return manifest.name && !manifest.private ? [{ dir: entry.name, name: manifest.name }] : [];
    });
};

/** `posthog` -> `Posthog`, for logical ids. */
const pascal = (dir: string) =>
  dir.replace(/(^|[-_])(\w)/g, (_, _sep: string, c: string) => c.toUpperCase());

export default Alchemy.Stack(
  "AlchemyExtNpm",
  {
    providers: NPM.providers(),
    state: Alchemy.localState(),
  },
  Effect.gen(function* () {
    const team = yield* NPM.Team("Maintainers", {
      org: ORG,
      name: "alchemy-maintainers",
      description: "Maintainers of the Alchemy providers in thomasfosterau/alchemy-ext",
    });

    for (const user of MAINTAINERS) {
      yield* NPM.TeamMember(`Maintainer${pascal(user)}`, { org: ORG, team: team.name, user });
    }

    const packages = workspacePackages();
    for (const pkg of packages) {
      const id = pascal(pkg.dir);

      const publisher = yield* NPM.TrustedPublisher(`${id}Publisher`, {
        package: pkg.name,
        publisher: PUBLISHER,
      });

      yield* NPM.PackageAccess(`${id}Access`, {
        package: publisher.package,
        access: "public",
        requireTwoFactor: true,
        allowTokensToBypass: false,
      });

      yield* NPM.TeamPackageAccess(`${id}Maintainers`, {
        org: ORG,
        team: team.name,
        package: publisher.package,
        permissions: "read-write",
      });
    }

    return {
      team: team.id,
      packages: packages.map((pkg) => pkg.name),
    };
  }),
);
