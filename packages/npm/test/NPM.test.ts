import { assert, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Access from "@distilled.cloud/npm/access";
import * as Org from "@distilled.cloud/npm/org";
import * as Teams from "@distilled.cloud/npm/team";
import * as NPM from "@thomasfosterau/alchemy-npm";
import * as Registry from "@thomasfosterau/alchemy-npm/Registry";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { MinimumLogLevel } from "effect/References";

// Live suite. npm requires two-factor authentication for these writes: an
// npm token (NPM_TOKEN or an `alchemy profile`), and a one-time password from
// a terminal prompt, NPM_OTP, or the NPM_OTP_SECRET used by automated runs.
//
// - NPM_TEST_PACKAGE: a package you maintain, e.g. `@you/alchemy-test`.
// - NPM_TEST_ORG and NPM_TEST_TEAM: an organization team to grant access to
//   NPM_TEST_PACKAGE (which must belong to that organization).
// - NPM_TEST_USER: a second account to put in NPM_TEST_ORG and on
//   NPM_TEST_PACKAGE's maintainers. Joining an organization takes an
//   emailed invitation, so make them a member first for the team test.
// - NPM_TEST_INVITEE: an account that is not in NPM_TEST_ORG. The test
//   invites it and then removes it.
// - NPM_TEST_TOKENS=1: create and revoke an access token (also needs
//   NPM_PASSWORD or a terminal for the password prompt).
const pkg = process.env.NPM_TEST_PACKAGE;
const org = process.env.NPM_TEST_ORG;
const team = process.env.NPM_TEST_TEAM;
const user = process.env.NPM_TEST_USER;
const invitee = process.env.NPM_TEST_INVITEE;
const tokens = process.env.NPM_TEST_TOKENS === "1";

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

test.provider.skipIf(!org)(
  "team: create, add member, delete",
  (stack) =>
    Effect.gen(function* () {
      const teams = () => Teams.getScopeTeams({ orgName: org! });
      yield* stack.destroy();

      const deployed = yield* stack.deploy(
        Effect.gen(function* () {
          const created = yield* NPM.Team("Team", {
            org: org!,
            name: "alchemy-test",
            description: "Created by the alchemy-npm tests",
          });
          if (user) {
            yield* NPM.TeamMember("Member", { org: created.org, team: created.name, user });
          }
          return created;
        }),
      );
      expect(deployed.id).toBe(`${org}:alchemy-test`);
      expect(yield* teams()).toContain(`${org}:alchemy-test`);

      yield* stack.destroy();
      expect(yield* teams()).not.toContain(`${org}:alchemy-test`);
    }).pipe(logLevel),
  { tags, timeout: 180_000 },
);

test.provider.skipIf(!org || !invitee)(
  "org member: invite, remove",
  (stack) =>
    Effect.gen(function* () {
      const role = () =>
        Org.getOrgMembership({ orgName: org! }).pipe(Effect.map((m) => m[invitee!]));
      yield* stack.destroy();

      const invited = yield* stack.deploy(NPM.OrgMember("Member", { org: org!, user: invitee! }));
      expect(invited.role).toBe("developer");

      // Redeploying with an invitation still open doesn't send another.
      const again = yield* stack.deploy(NPM.OrgMember("Member", { org: org!, user: invitee! }));
      expect(again.status).toBe(invited.status);

      yield* stack.destroy();
      expect(yield* role()).toBeUndefined();
    }).pipe(logLevel),
  { tags, timeout: 180_000 },
);

test.provider.skipIf(!pkg)(
  "dist-tag and deprecation: set, remove",
  (stack) =>
    Effect.gen(function* () {
      const latest = (yield* Registry.getDistTags({ package: pkg! })).latest;
      assert.isDefined(latest);
      yield* stack.destroy();

      yield* stack.deploy(
        Effect.all([
          NPM.DistTag("Tag", { package: pkg!, tag: "alchemy-test", version: latest }),
          NPM.PackageDeprecation("Deprecation", {
            package: pkg!,
            versions: latest,
            message: "alchemy-npm test deprecation",
          }),
        ]),
      );
      expect((yield* Registry.getDistTags({ package: pkg! }))["alchemy-test"]).toBe(latest);
      const deprecated = yield* Registry.readPackument(pkg!);
      expect(deprecated.versions?.[latest]?.deprecated).toBe("alchemy-npm test deprecation");

      yield* stack.destroy();
      expect((yield* Registry.getDistTags({ package: pkg! }))["alchemy-test"]).toBeUndefined();
      const restored = yield* Registry.readPackument(pkg!);
      expect(restored.versions?.[latest]?.deprecated ?? "").toBe("");
    }).pipe(logLevel),
  { tags, timeout: 180_000 },
);

test.provider.skipIf(!pkg || !user)(
  "package owner: add, remove",
  (stack) =>
    Effect.gen(function* () {
      const owners = () =>
        Registry.readPackument(pkg!).pipe(
          Effect.map((p) => (p.maintainers ?? []).map((m) => m.name)),
        );
      yield* stack.destroy();

      yield* stack.deploy(NPM.PackageOwner("Owner", { package: pkg!, user: user! }));
      expect(yield* owners()).toContain(user);

      yield* stack.destroy();
      expect(yield* owners()).not.toContain(user);
    }).pipe(logLevel),
  { tags, timeout: 180_000 },
);

test.provider.skipIf(!tokens)(
  "access token: create, replace, revoke",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const first = yield* stack.deploy(
        NPM.AccessToken("Token", { name: "alchemy-npm-test", expiresInDays: 1 }),
      );
      expect(Redacted.value(first.token)).toMatch(/^npm_/);

      const second = yield* stack.deploy(
        NPM.AccessToken("Token", {
          name: "alchemy-npm-test",
          description: "replaced",
          expiresInDays: 1,
        }),
      );
      expect(second.id).not.toBe(first.id);

      yield* stack.destroy();
    }).pipe(logLevel),
  { tags, timeout: 180_000 },
);
