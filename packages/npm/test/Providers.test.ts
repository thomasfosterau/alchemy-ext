import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import { Credentials } from "@distilled.cloud/npm/Credentials";
import * as NPM from "@thomasfosterau/alchemy-npm";
import { NpmOtp } from "@thomasfosterau/alchemy-npm/Otp";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";

// Offline suite: the resources' lifecycles against an in-memory stand-in for
// the registry. Credentials and the one-time password are provided as
// layers, so the suite runs the same whatever the environment holds.

interface Logged {
  readonly method: string;
  readonly path: string;
  readonly otp: string | null;
}

const packuments = new Map<string, Record<string, any>>();
const teams = new Set<string>();
const requests: Logged[] = [];
/** Responses to give the next matching requests instead of handling them. */
const refusals: Array<{ method: string; path: RegExp; status: number; otp?: boolean }> = [];

const json = (body: unknown, status = 200) => Response.json(body, { status });

const server = Bun.serve({
  port: 0,
  async fetch(request) {
    const path = decodeURIComponent(new URL(request.url).pathname);
    requests.push({ method: request.method, path, otp: request.headers.get("npm-otp") });
    const refusalIndex = refusals.findIndex(
      (r) => r.method === request.method && r.path.test(path),
    );
    const refusal = refusals[refusalIndex];
    if (refusal) {
      refusals.splice(refusalIndex, 1);
      const { status, otp } = refusal;
      return otp
        ? Response.json(
            { error: "OTP required" },
            { status, headers: { "www-authenticate": "OTP" } },
          )
        : json({ error: "Document update conflict" }, status);
    }

    const user = /^\/-\/user\/org\.couchdb\.user:(.+)$/.exec(path);
    if (user) return json({ name: user[1], email: `${user[1]}@example.com` });

    const scopeTeams = /^\/-\/org\/([^/]+)\/team$/.exec(path);
    if (scopeTeams) {
      const org = scopeTeams[1];
      if (request.method === "PUT") {
        const { name } = (await request.json()) as { name: string };
        teams.add(`${org}:${name}`);
        return json({}, 201);
      }
      return json([...teams].filter((team) => team.startsWith(`${org}:`)));
    }
    const team = /^\/-\/team\/([^/]+)\/([^/]+)$/.exec(path);
    if (team && request.method === "DELETE") {
      return teams.delete(`${team[1]}:${team[2]}`) ? json({}) : json({ error: "Not found" }, 404);
    }

    const [name] = path.slice(1).split("/-rev/");
    if (name === undefined) return json({ error: "Not found" }, 404);
    const packument = packuments.get(name);
    if (!packument) return json({ error: "Not found" }, 404);
    if (request.method === "PUT") {
      const body = (await request.json()) as Record<string, unknown>;
      if (body._rev !== packument._rev) return json({ error: "Document update conflict" }, 409);
      const [count] = String(packument._rev).split("-");
      packuments.set(name, { ...packument, ...body, _rev: `${Number(count) + 1}-x` });
      return json({ ok: true });
    }
    return json(packument);
  },
});

const otpRefusal = (method: string, path: RegExp) =>
  refusals.push({ method, path, status: 401, otp: true });

let otpAsks = 0;

const providers = NPM.providers().pipe(
  Layer.provide(
    Layer.mergeAll(
      Layer.succeed(
        Credentials,
        Effect.succeed({
          token: Redacted.make("npm_offline"),
          registryUrl: `http://localhost:${server.port}`,
        }),
      ),
      Layer.succeed(NpmOtp, {
        code: () =>
          Effect.sync(() => {
            otpAsks += 1;
            return Redacted.make("123456");
          }),
      }),
    ),
  ),
);

const { test } = Test.make({ providers });

const tags = ["provider:npm", "offline"];

/** Requests made while running `effect`, and how many codes it asked for. */
const during = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const before = requests.length;
    const asks = otpAsks;
    const result = yield* effect;
    return { result, requests: requests.slice(before), otpAsks: otpAsks - asks };
  });

const writes = (logged: ReadonlyArray<Logged>) =>
  logged.filter((r) => r.method !== "GET").map((r) => `${r.method} ${r.path} otp=${r.otp}`);

test.provider(
  "package owner: a write npm refuses for want of a one-time password is replayed with one",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      packuments.set("widget", { _id: "widget", _rev: "1-a", maintainers: [{ name: "ada" }] });
      otpRefusal("PUT", /^\/widget\/-rev\//);

      const added = yield* during(
        stack.deploy(NPM.PackageOwner("Owner", { package: "widget", user: "bob" })),
      );
      expect(writes(added.requests)).toEqual([
        "PUT /widget/-rev/1-a otp=null",
        "PUT /widget/-rev/1-a otp=123456",
      ]);
      expect(added.otpAsks).toBe(1);
      expect(packuments.get("widget")?.maintainers).toEqual([
        { name: "ada" },
        { name: "bob", email: "bob@example.com" },
      ]);

      const same = yield* during(
        stack.deploy(NPM.PackageOwner("Owner", { package: "widget", user: "bob" })),
      );
      expect(writes(same.requests)).toEqual([]);

      yield* stack.destroy();
      expect(packuments.get("widget")?.maintainers).toEqual([{ name: "ada" }]);
    }),
  { tags },
);

test.provider(
  "package owner: a conflicting write is retried on a fresh read, and fails after three retries",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      packuments.set("sprocket", { _id: "sprocket", _rev: "1-a", maintainers: [{ name: "ada" }] });
      refusals.push({ method: "PUT", path: /^\/sprocket\/-rev\//, status: 409 });

      const retried = yield* during(
        stack.deploy(NPM.PackageOwner("Owner", { package: "sprocket", user: "bob" })),
      );
      expect(writes(retried.requests)).toHaveLength(2);
      expect(packuments.get("sprocket")?.maintainers).toHaveLength(2);

      packuments.set("sprocket", { _id: "sprocket", _rev: "2-a", maintainers: [{ name: "ada" }] });
      for (let i = 0; i < 4; i++) {
        refusals.push({ method: "PUT", path: /^\/sprocket\/-rev\//, status: 409 });
      }
      const exit = yield* Effect.exit(
        during(stack.deploy(NPM.PackageOwner("Other", { package: "sprocket", user: "cy" }))),
      );
      expect(Exit.isFailure(exit)).toBe(true);
      expect(String(exit)).toContain("Conflict");
      expect(refusals).toHaveLength(0);

      yield* stack.destroy();
    }),
  { tags },
);

test.provider(
  "package owner: removing the last maintainer fails and writes nothing",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      packuments.set("gizmo", { _id: "gizmo", _rev: "1-a", maintainers: [{ name: "ada" }] });
      yield* stack.deploy(NPM.PackageOwner("Owner", { package: "gizmo", user: "ada" }));

      const removed = yield* during(Effect.exit(stack.destroy()));
      expect(Exit.isFailure(removed.result)).toBe(true);
      expect(String(removed.result)).toContain("LastPackageOwner");
      expect(writes(removed.requests)).toEqual([]);

      packuments.set("gizmo", {
        _id: "gizmo",
        _rev: "2-a",
        maintainers: [{ name: "ada" }, { name: "bob" }],
      });
      yield* stack.destroy();
      expect(packuments.get("gizmo")?.maintainers).toEqual([{ name: "bob" }]);
    }),
  { tags },
);

test.provider(
  "package deprecation: narrowing the range lifts only this resource's message",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      packuments.set("gadget", {
        _id: "gadget",
        _rev: "1-a",
        versions: { "1.0.0": {}, "1.1.0": {}, "2.0.0": {} },
      });
      const deprecated = (version: string) =>
        packuments.get("gadget")?.versions[version].deprecated as string | undefined;

      yield* stack.deploy(
        NPM.PackageDeprecation("Old", { package: "gadget", versions: "<2", message: "Use 2.x" }),
      );
      expect([deprecated("1.0.0"), deprecated("1.1.0"), deprecated("2.0.0")]).toEqual([
        "Use 2.x",
        "Use 2.x",
        undefined,
      ]);

      // Published after the deploy, and deprecated by someone else.
      const packument = packuments.get("gadget")!;
      packument.versions["1.2.0"] = { deprecated: "Broken build" };

      yield* stack.deploy(
        NPM.PackageDeprecation("Old", { package: "gadget", versions: "<1.1", message: "Use 2.x" }),
      );
      expect([deprecated("1.0.0"), deprecated("1.1.0"), deprecated("1.2.0")]).toEqual([
        "Use 2.x",
        "",
        "Broken build",
      ]);

      const same = yield* during(
        stack.deploy(
          NPM.PackageDeprecation("Old", {
            package: "gadget",
            versions: "<1.1",
            message: "Use 2.x",
          }),
        ),
      );
      expect(writes(same.requests)).toEqual([]);

      yield* stack.destroy();
      expect(deprecated("1.0.0")).toBe("");
      expect(deprecated("1.2.0")).toBe("Broken build");
    }),
  { tags },
);

test.provider(
  "team: created under the organization, deleted at its own path",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const created = yield* during(stack.deploy(NPM.Team("Devs", { org: "acme", name: "devs" })));
      expect(created.result.id).toBe("acme:devs");
      expect(writes(created.requests)).toEqual(["PUT /-/org/acme/team otp=null"]);

      otpRefusal("DELETE", /^\/-\/team\//);
      const deleted = yield* during(stack.destroy());
      expect(writes(deleted.requests)).toEqual([
        "DELETE /-/team/acme/devs otp=null",
        "DELETE /-/team/acme/devs otp=123456",
      ]);
      expect(teams.has("acme:devs")).toBe(false);
    }),
  { tags },
);
