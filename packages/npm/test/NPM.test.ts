import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Access from "@distilled.cloud/npm/access";
import * as NPM from "@thomasfosterau/alchemy-npm";
import * as Effect from "effect/Effect";
import { MinimumLogLevel } from "effect/References";

// Live suite. npm requires two-factor authentication for these writes, so
// it runs by hand: an npm token (NPM_TOKEN or an `alchemy profile`), and a
// one-time password from a terminal prompt or NPM_OTP.
//
// - NPM_TEST_PACKAGE: a package you maintain, e.g. `@you/alchemy-test`.
// - NPM_TEST_ORG and NPM_TEST_TEAM: an organization team to grant access to
//   NPM_TEST_PACKAGE (which must belong to that organization).
const pkg = process.env.NPM_TEST_PACKAGE;
const org = process.env.NPM_TEST_ORG;
const team = process.env.NPM_TEST_TEAM;

const { test } = Test.make({ providers: NPM.providers() });

const logLevel = Effect.provideService(MinimumLogLevel, process.env.DEBUG ? "Debug" : "Info");
const tags = ["provider:npm", "live"];

test.provider.skipIf(!pkg)(
  "trusted publisher: create, change workflow, delete",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const first = yield* stack.deploy(
        NPM.TrustedPublisher("Publisher", {
          package: pkg!,
          publisher: { type: "github", repository: "acme/alchemy-test", workflow: "release.yml" },
        }),
      );
      expect(first.publisher).toEqual({
        type: "github",
        repository: "acme/alchemy-test",
        workflow: "release.yml",
      });
      expect(first.permissions).toEqual(["createPackage"]);

      const second = yield* stack.deploy(
        NPM.TrustedPublisher("Publisher", {
          package: pkg!,
          publisher: {
            type: "github",
            repository: "acme/alchemy-test",
            workflow: "publish.yml",
            environment: "npm",
          },
          permissions: ["createStagedPackage", "manageDistTags"],
        }),
      );
      expect(second.publisher).toMatchObject({ workflow: "publish.yml", environment: "npm" });
      expect([...second.permissions].sort()).toEqual(["createStagedPackage", "manageDistTags"]);

      yield* stack.destroy();
    }).pipe(logLevel),
  { tags, timeout: 180_000 },
);

test.provider.skipIf(!pkg || !org || !team)(
  "team package access: grant, change level, revoke",
  (stack) =>
    Effect.gen(function* () {
      const grants = () => Access.getTeamPackageGrants({ orgName: org!, teamName: team! });
      yield* stack.destroy();

      yield* stack.deploy(
        NPM.TeamPackageAccess("Grant", { org: org!, team: team!, package: pkg! }),
      );
      expect((yield* grants())[pkg!]).toMatch(/write/);

      yield* stack.deploy(
        NPM.TeamPackageAccess("Grant", {
          org: org!,
          team: team!,
          package: pkg!,
          permissions: "read-only",
        }),
      );
      expect((yield* grants())[pkg!]).toMatch(/read(-only)?$/);

      yield* stack.destroy();
      expect((yield* grants())[pkg!]).toBeUndefined();
    }).pipe(logLevel),
  { tags, timeout: 180_000 },
);
