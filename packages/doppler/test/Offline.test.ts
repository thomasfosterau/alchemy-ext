import * as Test from "@alchemy.run/test/Vitest";
import * as DopplerCredentials from "@distilled.cloud/doppler/Credentials";
import { expect } from "@effect/vitest";
import * as Doppler from "@thomasfosterau/alchemy-doppler";
import { adopt } from "alchemy/AdoptPolicy";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import { serve } from "../../../test/serve.ts";

// Offline suite: runs the providers against an in-memory stand-in for the
// Doppler API. It mirrors Doppler only as far as these tests need: an
// environment brings its root config, a root config can't be created or
// deleted on its own, and a discovery URL with a `.well-known` path is refused.

interface ConfigRecord {
  readonly name: string;
  readonly environment: string;
  readonly root: boolean;
  inheritable: boolean;
  inherits: ReadonlyArray<Doppler.ConfigRef>;
  secrets: Record<string, string>;
}
interface Identity {
  readonly slug: string;
  readonly name: string;
  readonly config: {
    readonly discovery_url: string;
    readonly claims_type: string;
    readonly claims: Readonly<Record<string, ReadonlyArray<string>>>;
  };
  readonly ttl_seconds: number;
}
interface Account {
  readonly slug: string;
  name: string;
  workplace_role: { readonly identifier: string };
  identities: Map<string, Identity>;
}
interface Member {
  readonly role: { readonly identifier: string };
  readonly environments: ReadonlyArray<string>;
}

const empty = () => ({
  projects: new Map<string, { id: string; name: string; description: string }>(),
  environments: new Map<string, { id: string; name: string }>(),
  configs: new Map<string, ConfigRecord>(),
  accounts: new Map<string, Account>(),
  members: new Map<string, Member>(),
});
let doppler = empty();
let writes: string[] = [];
let nextId = 1;

const json = (body: unknown, status = 200) => Response.json(body, { status });
const missing = () => json({ messages: ["Not found"], success: false }, 404);
const refused = (message: string) => json({ messages: [message], success: false }, 400);

const rootConfig = (environment: string): ConfigRecord => ({
  name: environment,
  environment,
  root: true,
  inheritable: false,
  inherits: [],
  secrets: {},
});

const identities = async (method: string, account: Account, id: string | undefined, body: any) => {
  if (method === "POST" || method === "PUT") {
    if (body.config.discovery_url.includes(".well-known")) return refused("Invalid discovery URL");
    const { name, config, ttl_seconds } = body;
    const identity = { slug: id ?? `identity-${nextId++}`, name, config, ttl_seconds };
    account.identities.set(identity.slug, identity);
    return json({ identity });
  }
  if (id === undefined) return json({ identities: [...account.identities.values()] });
  const identity = account.identities.get(id);
  if (identity === undefined) return missing();
  if (method === "DELETE") account.identities.delete(id);
  return json({ identity });
};

const accounts = (method: string, slug: string | undefined, url: URL, body: any) => {
  if (slug === undefined) {
    if (method === "POST") {
      const account: Account = {
        slug: `sa-${nextId++}`,
        name: body.name,
        workplace_role: body.workplace_role ?? { identifier: "viewer" },
        identities: new Map(),
      };
      doppler.accounts.set(account.slug, account);
      return json({ service_account: account });
    }
    const page = Number(url.searchParams.get("page") ?? "1");
    const size = Number(url.searchParams.get("per_page") ?? "20");
    const all = [...doppler.accounts.values()];
    return json({ service_accounts: all.slice((page - 1) * size, page * size) });
  }
  const account = doppler.accounts.get(slug);
  if (account === undefined) return missing();
  if (method === "DELETE") doppler.accounts.delete(slug);
  if (method === "PATCH") {
    account.name = body.name ?? account.name;
    account.workplace_role = body.workplace_role ?? account.workplace_role;
  }
  return json({ service_account: account });
};

const members = (method: string, key: string, body: any) => {
  if (method === "GET" && !doppler.members.has(key)) return missing();
  if (method === "DELETE") return json({ success: doppler.members.delete(key) });
  if (method !== "GET") {
    doppler.members.set(key, {
      role: { identifier: body.role },
      environments: body.environments,
    });
  }
  return json({ member: doppler.members.get(key) });
};

const config = (method: string, action: string, key: string, input: any) => {
  const record = doppler.configs.get(key);
  if (record === undefined) return missing();
  switch (action) {
    case "":
      if (method === "DELETE") {
        if (record.root) return refused("Can't delete a root config");
        doppler.configs.delete(key);
      }
      return json({ config: record });
    case "/inheritable":
      record.inheritable = input.inheritable;
      return json({ config: record });
    case "/inherits":
      record.inherits = input.inherits;
      return json({ config: record });
    case "/secrets":
      Object.assign(record.secrets, input.secrets);
      return json({ secrets: {} });
    case "/secret": {
      const value = record.secrets[input.name];
      if (value === undefined) return missing();
      if (method === "DELETE") delete record.secrets[input.name];
      return json({ name: input.name, value: { raw: value, computed: value } });
    }
    default:
      return missing();
  }
};

const server = await serve(async (request) => {
  const url = new URL(request.url);
  const { method } = request;
  const path = url.pathname.replace(/^\/v3/, "");
  const text = await request.text();
  const body = text === "" ? {} : JSON.parse(text);
  // Doppler takes some arguments in the query and some in the body.
  const input = { ...Object.fromEntries(url.searchParams), ...body };
  if (method !== "GET") writes.push(`${method} ${path}`);

  const account =
    /^\/workplace\/service_accounts(?:\/service_account\/([^/]+)(\/identities(?:\/identity\/([^/]+))?)?)?$/.exec(
      path,
    );
  if (account !== null) {
    const [, slug, nested, id] = account;
    if (nested === undefined) return accounts(method, slug, url, input);
    const owner = doppler.accounts.get(slug ?? "");
    return owner === undefined ? missing() : identities(method, owner, id, input);
  }
  const member = /^\/projects\/project\/members(?:\/member\/([^/]+)\/([^/]+))?$/.exec(path);
  if (member !== null) {
    return members(
      method,
      `${input.project}/${member[1] ?? input.type}/${member[2] ?? input.slug}`,
      input,
    );
  }
  if (path.startsWith("/configs/config")) {
    return config(
      method,
      path.slice("/configs/config".length),
      `${input.project}/${input.config}`,
      input,
    );
  }
  const environment = `${input.project}/${input.environment}`;
  switch (`${method} ${path}`) {
    case "POST /projects": {
      const project = { id: input.name, name: input.name, description: input.description };
      doppler.projects.set(project.id, project);
      return json({ project });
    }
    case "GET /projects/project":
    case "POST /projects/project":
    case "DELETE /projects/project": {
      const project = doppler.projects.get(input.project);
      if (project === undefined) return missing();
      if (method === "DELETE") doppler.projects.delete(input.project);
      if (method === "POST") project.description = input.description;
      return json({ project });
    }
    case "POST /environments": {
      const record = { id: input.slug, name: input.name };
      doppler.environments.set(`${input.project}/${input.slug}`, record);
      doppler.configs.set(`${input.project}/${input.slug}`, rootConfig(input.slug));
      return json({ environment: record });
    }
    case "GET /environments/environment":
    case "PUT /environments/environment":
    case "DELETE /environments/environment": {
      const record = doppler.environments.get(environment);
      if (record === undefined) return missing();
      if (method === "PUT") record.name = input.name;
      if (method === "DELETE") {
        doppler.environments.delete(environment);
        doppler.configs.delete(environment);
      }
      return json({ environment: record });
    }
    case "POST /configs": {
      if (input.name === input.environment) return refused("A root config can't be created");
      const record = { ...rootConfig(input.environment), name: input.name, root: false };
      doppler.configs.set(`${input.project}/${input.name}`, record);
      return json({ config: record });
    }
    default:
      return missing();
  }
});

// Credentials are provided as a layer, not read from the environment, so the
// suite never reaches Doppler, whatever token is exported.
const { test } = Test.make({
  providers: Doppler.providers().pipe(
    Layer.provide(
      DopplerCredentials.fromApiKey({
        apiKey: Redacted.make("dp.offline"),
        apiBaseUrl: `http://localhost:${server.port}`,
      }),
    ),
    Layer.orDie,
  ),
});

const reset = () => {
  doppler = empty();
  writes = [];
  nextId = 1;
};

/** Writes made while running `effect`. */
const writesDuring = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.suspend(() => {
    writes = [];
    return Effect.map(effect, (result) => ({ result, writes }));
  });

test.provider("a project, its environments and their configs", (stack) =>
  Effect.gen(function* () {
    yield* stack.destroy();
    reset();
    const program = (props: {
      readonly description: string;
      readonly staging: string;
      readonly inherits: ReadonlyArray<string>;
    }) =>
      Effect.gen(function* () {
        const project = yield* Doppler.Project("Project", {
          name: "api",
          description: props.description,
        });
        const shared = yield* Doppler.Environment("Shared", {
          project: project.slug,
          slug: "shared",
          name: "Shared",
        });
        const staging = yield* Doppler.Environment("Staging", {
          project: project.slug,
          slug: "stg",
          name: props.staging,
        });
        const sharedConfig = yield* Doppler.Config("SharedConfig", {
          project: project.slug,
          environment: shared.slug,
          name: "shared",
          inheritable: true,
        }).pipe(adopt(true));
        const branch = yield* Doppler.Config("SharedBranch", {
          project: project.slug,
          environment: shared.slug,
          name: "shared_extra",
          inheritable: true,
        });
        const names = { shared: sharedConfig.name, shared_extra: branch.name };
        return yield* Doppler.Config("StagingConfig", {
          project: project.slug,
          environment: staging.slug,
          name: "stg",
          inherits: props.inherits.map((name) => ({
            project: project.slug,
            config: names[name as keyof typeof names],
          })),
        }).pipe(adopt(true));
      });
    const first = {
      description: "The API",
      staging: "Staging",
      inherits: ["shared", "shared_extra"],
    };

    const created = yield* stack.deploy(program(first));
    expect(created).toMatchObject({
      root: true,
      inherits: [
        { project: "api", config: "shared" },
        { project: "api", config: "shared_extra" },
      ],
    });
    expect(doppler.configs.get("api/shared")?.inheritable).toEqual(true);

    const same = yield* writesDuring(stack.deploy(program(first), { force: true }));
    expect(same.writes).toEqual([]);

    // The order decides which config wins, so a new one is written.
    const changed = yield* writesDuring(
      stack.deploy(
        program({
          description: "Our API",
          staging: "Pre-production",
          inherits: ["shared_extra", "shared"],
        }),
      ),
    );
    expect(changed.writes.toSorted()).toEqual([
      "POST /configs/config/inherits",
      "POST /projects/project",
      "PUT /environments/environment",
    ]);

    // Root configs go with their environments.
    const destroyed = yield* writesDuring(stack.destroy());
    expect(destroyed.writes.toSorted()).toEqual([
      "DELETE /configs/config",
      "DELETE /environments/environment",
      "DELETE /environments/environment",
      "DELETE /projects/project",
    ]);
    expect(doppler).toEqual(empty());
  }),
);

test.provider("a root config can't stand in for a missing environment", (stack) =>
  Effect.gen(function* () {
    yield* stack.destroy();
    reset();
    const exit = yield* Effect.exit(
      stack.deploy(Doppler.Config("Config", { project: "api", environment: "stg", name: "stg" })),
    );
    expect(JSON.stringify(exit)).toContain("RootConfigMissing");
    expect(writes).toEqual([]);
    yield* stack.destroy();
  }),
);

test.provider("a secret's value reaches Doppler and never the attributes", (stack) =>
  Effect.gen(function* () {
    yield* stack.destroy();
    reset();
    const live = rootConfig("stg");
    live.secrets = { API_TOKEN: "set-by-hand" };
    doppler.configs.set("api/stg", live);
    const secret = (value: string) =>
      Doppler.Secret("Token", {
        project: "api",
        config: "stg",
        name: "API_TOKEN",
        value: Redacted.make(value),
      });
    const attributes = {
      project: "api",
      config: "stg",
      name: "API_TOKEN",
      updatedAt: expect.any(String),
    };

    const unowned = yield* writesDuring(Effect.exit(stack.deploy(secret("minted-1"))));
    expect(unowned.result._tag).toEqual("Failure");
    expect(live.secrets).toEqual({ API_TOKEN: "set-by-hand" });

    // `toEqual`: no attribute beyond these, so neither the old value nor the new.
    const adopted = yield* stack.deploy(secret("minted-1").pipe(adopt(true)));
    expect(adopted).toEqual(attributes);
    expect(live.secrets).toEqual({ API_TOKEN: "minted-1" });

    const updated = yield* stack.deploy(secret("minted-2"));
    expect(updated).toEqual(attributes);
    expect(live.secrets).toEqual({ API_TOKEN: "minted-2" });

    yield* stack.destroy();
    expect(live.secrets).toEqual({});

    const created = yield* stack.deploy(secret("minted-3"));
    expect(created).toEqual(attributes);
    yield* stack.destroy();
  }),
);

test.provider("a service account that signs in with OIDC and reads a project", (stack) =>
  Effect.gen(function* () {
    yield* stack.destroy();
    reset();
    const claims = {
      aud: ["https://github.com/acme"],
      sub: ["repo:acme/api:environment:staging", "repo:acme/api:environment:preview"],
    };
    const environments = ["stg", "dev"];
    const program = (props: {
      readonly claims: Doppler.ServiceAccountIdentityProps["claims"];
      readonly environments: ReadonlyArray<string>;
      readonly workplaceRole?: string;
    }) =>
      Effect.gen(function* () {
        const account = yield* Doppler.ServiceAccount("Deploy", {
          name: "api-staging",
          workplaceRole: props.workplaceRole ?? "no_access",
        });
        yield* Doppler.ProjectMember("Access", {
          project: "api",
          type: "service_account",
          slug: account.slug,
          role: "viewer",
          environments: props.environments,
        });
        return yield* Doppler.ServiceAccountIdentity("Identity", {
          serviceAccount: account.slug,
          name: "github-actions",
          claimsType: "exact",
          claims: props.claims,
          ttlSeconds: 1800,
        });
      });

    const created = yield* stack.deploy(program({ claims, environments }));
    expect(created).toMatchObject({
      discoveryUrl: "https://token.actions.githubusercontent.com",
      claims,
    });
    const { serviceAccount, identityId } = created;

    const reordered = program({
      claims: { sub: claims.sub.toReversed(), aud: claims.aud },
      environments: environments.toReversed(),
    });
    const plan = yield* stack.plan(reordered);
    expect(Object.values(plan.resources).map((node) => node?.action)).toEqual([
      "noop",
      "noop",
      "noop",
    ]);
    // Forced, each compares with the live object instead, and still writes nothing.
    const forced = yield* writesDuring(stack.deploy(reordered, { force: true }));
    expect(forced.writes).toEqual([]);

    const account = `/workplace/service_accounts/service_account/${serviceAccount}`;
    const narrowed = yield* writesDuring(
      stack.deploy(
        program({
          claims: { ...claims, sub: claims.sub.slice(0, 1) },
          environments: ["stg"],
          workplaceRole: "viewer",
        }),
      ),
    );
    expect(narrowed.writes.toSorted()).toEqual([
      `PATCH /projects/project/members/member/service_account/${serviceAccount}`,
      `PATCH ${account}`,
      `PUT ${account}/identities/identity/${identityId}`,
    ]);
    expect(narrowed.result.identityId).toEqual(identityId);

    yield* stack.destroy();
    expect(doppler).toEqual(empty());
  }),
);

test.provider("finds a service account by name past the first page", (stack) =>
  Effect.gen(function* () {
    yield* stack.destroy();
    reset();
    for (let index = 0; index < 101; index++) {
      const slug = `by-hand-${index}`;
      doppler.accounts.set(slug, {
        slug,
        name: slug,
        workplace_role: { identifier: "no_access" },
        identities: new Map(),
      });
    }
    const adopted = yield* writesDuring(
      stack.deploy(Doppler.ServiceAccount("Deploy", { name: "by-hand-100" }).pipe(adopt(true))),
    );
    expect(adopted.result).toEqual({
      slug: "by-hand-100",
      name: "by-hand-100",
      workplaceRole: "no_access",
    });
    expect(adopted.writes).toEqual([]);
    yield* stack.destroy();
  }),
);
