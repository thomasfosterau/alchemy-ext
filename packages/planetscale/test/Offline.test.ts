import * as Upstream from "@alchemy.run/planetscale";
import * as Test from "@alchemy.run/test/Vitest";
import { Credentials } from "@distilled.cloud/planetscale/Credentials";
import { expect, it } from "@effect/vitest";
import * as Planetscale from "@thomasfosterau/alchemy-planetscale";
import { adopt } from "alchemy/AdoptPolicy";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import { serve } from "../../../test/serve.ts";

// Offline suite: runs the provider against an in-memory stand-in for the
// PlanetScale API, which lists one trust a page. It mirrors PlanetScale only
// as far as these tests need.

interface Writable {
  readonly display_name: string;
  readonly max_ttl_seconds: number;
  readonly conditions: ReadonlyArray<Planetscale.TrustCondition>;
  readonly accesses: ReadonlyArray<Planetscale.TrustAccess>;
}
interface Trust extends Writable {
  readonly id: string;
  readonly organization: string;
  readonly provider: string;
}

let trusts = new Map<string, Trust>();
let writes: string[] = [];
let nextId = 1;

const json = (body: unknown, status = 200) => Response.json(body, { status });
const missing = () => json({ code: "not_found", message: "Not Found" }, 404);

/** PlanetScale reports an access with the resource it is on. */
const reported = ({ organization, accesses, ...trust }: Trust) => ({
  ...trust,
  audience: `planetscale:${trust.id}`,
  accesses: accesses.map(({ access, database }) => ({
    access,
    resource_name: database ?? organization,
    resource_type: database === undefined ? "Organization" : "Database",
  })),
});

const server = await serve(async (request) => {
  const url = new URL(request.url);
  const match = /^\/v1\/organizations\/([^/]+)\/oidc-trusts(?:\/([^/]+))?$/.exec(url.pathname);
  const organization = match?.[1];
  const id = match?.[2];
  if (organization === undefined) return missing();
  const { method } = request;
  if (method !== "GET") writes.push(`${method} ${organization}${id === undefined ? "" : `/${id}`}`);

  if (id === undefined) {
    if (method === "POST") {
      const body = (await request.json()) as Writable & { readonly provider: string };
      const trust = { ...body, id: `trust-${nextId++}`, organization };
      trusts.set(trust.id, trust);
      return json(reported(trust));
    }
    const all = [...trusts.values()].filter((trust) => trust.organization === organization);
    const page = Number(url.searchParams.get("page") ?? "1");
    return json({
      data: all.slice(page - 1, page).map(reported),
      next_page: page < all.length ? page + 1 : null,
    });
  }

  const trust = trusts.get(id);
  if (trust?.organization !== organization) return missing();
  if (method === "DELETE") {
    trusts.delete(id);
    return new Response(null, { status: 204 });
  }
  if (method === "PATCH") {
    const updated = { ...trust, ...((await request.json()) as Writable) };
    trusts.set(id, updated);
    return json(reported(updated));
  }
  return json(reported(trust));
});

// Credentials are provided as a layer, not read from the environment, so the
// suite never reaches PlanetScale, whatever token is exported.
const { test } = Test.make({
  providers: Planetscale.providers().pipe(
    Layer.provide(
      Layer.succeed(
        Credentials,
        Effect.succeed({
          tokenId: Redacted.make("offline"),
          token: Redacted.make("pscale_tkn_offline"),
          organization: "acme",
          apiBaseUrl: `http://localhost:${server.port}/v1`,
        }),
      ),
    ),
  ),
});

const reset = (seed: ReadonlyArray<Trust> = []) => {
  trusts = new Map(seed.map((trust) => [trust.id, trust]));
  writes = [];
  nextId = 1;
};

/** Writes made while running `effect`. */
const writesDuring = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.suspend(() => {
    writes = [];
    return Effect.map(effect, (result) => ({ result, writes }));
  });

const conditions = Planetscale.githubEnvironmentConditions({
  repositoryId: 1,
  repositoryOwnerId: 2,
  environment: "staging",
  jobWorkflowRefs: ["acme/api/.github/workflows/deploy.yml@refs/heads/main"],
});
const accesses = [
  { access: "read_branch", database: "api" },
  { access: "connect_branch", database: "api" },
  { access: "read_organization" },
];
const staging = (props: Partial<Planetscale.OidcTrustProps> = {}) =>
  Planetscale.OidcTrust("Staging", {
    name: "api staging",
    provider: "github_actions",
    maxTtlSeconds: 900,
    conditions,
    accesses,
    ...props,
  });

test.provider("creates, updates in place, ignores order, and deletes", (stack) =>
  Effect.gen(function* () {
    yield* stack.destroy();
    reset();

    const created = yield* writesDuring(stack.deploy(staging()));
    expect(created.writes).toEqual(["POST acme"]);
    expect(created.result).toMatchObject({
      trustId: "trust-1",
      organization: "acme",
      audience: "planetscale:trust-1",
      accesses,
    });
    expect(trusts.get("trust-1")?.conditions).toEqual([
      { claim: "repository_id", value: "1" },
      { claim: "repository_owner_id", value: "2" },
      { claim: "environment", value: "staging" },
      {
        claim: "job_workflow_ref",
        value: "acme/api/.github/workflows/deploy.yml@refs/heads/main",
      },
    ]);

    const reordered = staging({
      conditions: conditions.toReversed(),
      accesses: accesses.toReversed(),
    });
    const plan = yield* stack.plan(reordered);
    expect(plan.resources["Staging"]?.action).toEqual("noop");
    // Forced, it compares with the live trust instead, and still writes nothing.
    const forced = yield* writesDuring(stack.deploy(reordered, { force: true }));
    expect(forced.writes).toEqual([]);

    const updated = yield* writesDuring(stack.deploy(staging({ maxTtlSeconds: 1800 })));
    expect(updated.writes).toEqual(["PATCH acme/trust-1"]);
    expect(updated.result).toMatchObject({ trustId: "trust-1", maxTtlSeconds: 1800 });

    // Naming the organization it already lives in moves nothing.
    const named = yield* writesDuring(
      stack.deploy(staging({ maxTtlSeconds: 1800, organization: "acme" })),
    );
    expect(named.writes).toEqual([]);

    const destroyed = yield* writesDuring(stack.destroy());
    expect(destroyed.writes).toEqual(["DELETE acme/trust-1"]);
    expect(trusts.size).toEqual(0);
  }),
);

test.provider("replaces a trust whose provider or organization changes", (stack) =>
  Effect.gen(function* () {
    yield* stack.destroy();
    reset();
    yield* stack.deploy(staging());

    // The new trust keeps the old one's name, and must not be mistaken for it.
    const provider = yield* writesDuring(stack.deploy(staging({ provider: "buildkite" })));
    expect(provider.writes).toEqual(["POST acme", "DELETE acme/trust-1"]);
    expect(provider.result.trustId).toEqual("trust-2");

    const moved = yield* writesDuring(
      stack.deploy(staging({ provider: "buildkite", organization: "other" })),
    );
    expect(moved.writes).toEqual(["POST other", "DELETE acme/trust-2"]);
    expect([...trusts.values()]).toMatchObject([{ organization: "other", provider: "buildkite" }]);

    yield* stack.destroy();
  }),
);

test.provider("takes over a trust made by hand only with adopt, from any page", (stack) =>
  Effect.gen(function* () {
    yield* stack.destroy();
    const byHand = {
      organization: "acme",
      provider: "github_actions",
      max_ttl_seconds: 900,
      conditions,
      accesses,
    };
    reset([
      { ...byHand, id: "other", display_name: "web staging" },
      { ...byHand, id: "by-hand", display_name: "api staging" },
    ]);

    const refused = yield* writesDuring(Effect.exit(stack.deploy(staging())));
    expect(refused.result._tag).toEqual("Failure");
    expect(refused.writes).toEqual([]);

    const adopted = yield* writesDuring(stack.deploy(staging().pipe(adopt(true))));
    expect(adopted.writes).toEqual([]);
    expect(adopted.result.trustId).toEqual("by-hand");

    yield* stack.destroy();
  }),
);

test.provider("providers registers upstream's resources beside ours", (stack) =>
  Effect.gen(function* () {
    const registered = yield* stack.deploy(
      Effect.gen(function* () {
        const upstream = yield* Planetscale.Providers;
        const ours = yield* Planetscale.ManagementProviders;
        return [...Object.keys(upstream.providers), ...Object.keys(ours.providers)];
      }),
    );
    expect(registered).toEqual(
      expect.arrayContaining(["Planetscale.PostgresDatabase", "Planetscale.OidcTrust"]),
    );
  }),
);

it("replaces no upstream export but `providers`", () => {
  const ours: Readonly<Record<string, unknown>> = Planetscale;
  const replaced = Object.entries(Upstream).flatMap(([name, value]) =>
    ours[name] === value ? [] : [name],
  );
  expect(replaced).toEqual(["providers"]);
});
