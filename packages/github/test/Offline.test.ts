import * as Upstream from "@alchemy.run/github";
import * as Test from "@alchemy.run/test/Vitest";
import { Credentials } from "@distilled.cloud/github/Credentials";
import { expect, it } from "@effect/vitest";
import * as GitHub from "@thomasfosterau/alchemy-github";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import { serve } from "../../../test/serve.ts";

// Offline suite: runs the providers against an in-memory stand-in for the
// GitHub API, which refuses a toggle whose prerequisite is off, as GitHub
// does. It mirrors GitHub only as far as these tests need.

const off = () => ({
  alerts: false,
  fixes: false,
  scanning: false,
  push: false,
  reporting: false,
  immutable: false,
  actions: { enabled: true, allowed_actions: "all", sha_pinning_required: false },
  workflow: { default_workflow_permissions: "write", can_approve_pull_request_reviews: true },
});
let repository = off();
let variables = new Map<string, { name: string; value: string }>();
let writes: string[] = [];

const json = (body: unknown, status = 200) => Response.json(body, { status });
const done = () => new Response(null, { status: 204 });
const missing = () => json({ message: "Not Found" }, 404);
const refused = () => json({ message: "Validation Failed" }, 422);
const status = (on: boolean) => ({ status: on ? "enabled" : "disabled" });

const server = await serve(async (request) => {
  // An Enterprise host serves the API under `/api/v3`.
  const path = new URL(request.url).pathname.replace(/^\/api\/v3/, "");
  if (!path.startsWith("/repos/acme/api")) return missing();
  const setting = path.slice("/repos/acme/api".length);
  const { method } = request;
  if (method !== "GET") writes.push(`${method} ${setting}`);
  const on = method === "PUT";
  switch (setting) {
    case "": {
      if (method === "PATCH") {
        const { security_and_analysis: change } = (await request.json()) as {
          security_and_analysis: Record<string, { status: string }>;
        };
        const scanning = change.secret_scanning;
        const push = change.secret_scanning_push_protection;
        if (scanning) repository.scanning = scanning.status === "enabled";
        if (push) {
          if (!repository.scanning) return refused();
          repository.push = push.status === "enabled";
        }
      }
      return json({
        security_and_analysis: {
          secret_scanning: status(repository.scanning),
          secret_scanning_push_protection: status(repository.push),
        },
      });
    }
    case "/vulnerability-alerts":
      if (method === "GET") return repository.alerts ? done() : missing();
      if (!on && repository.fixes) return refused();
      repository.alerts = on;
      return done();
    case "/automated-security-fixes":
      if (method === "GET") return json({ enabled: repository.fixes, paused: false });
      if (!repository.alerts) return refused();
      repository.fixes = on;
      return done();
    case "/private-vulnerability-reporting":
      if (method === "GET") return json({ enabled: repository.reporting });
      repository.reporting = on;
      return done();
    case "/immutable-releases":
      if (method === "GET") {
        return repository.immutable ? json({ enabled: true, enforced_by_owner: false }) : missing();
      }
      repository.immutable = on;
      return done();
    case "/actions/permissions":
      if (method === "GET") return json(repository.actions);
      repository.actions = (await request.json()) as typeof repository.actions;
      return done();
    case "/actions/permissions/workflow":
      if (method === "GET") return json(repository.workflow);
      repository.workflow = (await request.json()) as typeof repository.workflow;
      return done();
    case "/actions/variables": {
      const variable = (await request.json()) as { name: string; value: string };
      variables.set(variable.name, variable);
      return json({}, 201);
    }
    default: {
      const name = setting.replace("/actions/variables/", "");
      const variable = variables.get(name);
      if (variable === undefined) return missing();
      if (method === "GET") return json({ ...variable, created_at: "", updated_at: "" });
      variables.delete(name);
      return done();
    }
  }
});

// Credentials are provided as a layer, not read from the environment, so the
// suite never reaches GitHub, whatever token is exported.
const { test } = Test.make({
  providers: GitHub.providers().pipe(
    Layer.provide(
      Layer.succeed(
        Credentials,
        Effect.succeed({
          token: Redacted.make("ghp_offline"),
          apiBaseUrl: `http://localhost:${server.port}`,
          userAgent: "alchemy-github-offline",
        }),
      ),
    ),
  ),
});

const scope = { owner: "acme", repository: "api" };

/** Writes made while running `effect`. */
const writesDuring = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.suspend(() => {
    writes = [];
    return Effect.map(effect, (result) => ({ result, writes }));
  });

test.provider(
  "security settings: writes what differs, prerequisites first, and leaves the rest alone",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      repository = off();
      const security = (props: Partial<GitHub.SecuritySettingsProps>) =>
        GitHub.SecuritySettings("Security", { ...scope, ...props });
      const all = {
        // Listed dependants first: the provider orders them.
        automatedSecurityFixes: true,
        vulnerabilityAlerts: true,
        secretScanningPushProtection: true,
        secretScanning: true,
      };

      const first = yield* writesDuring(stack.deploy(security(all)));
      expect(first.writes).toEqual([
        "PUT /vulnerability-alerts",
        "PUT /automated-security-fixes",
        "PATCH ",
        "PATCH ",
      ]);
      expect(first.result).toMatchObject({
        ...all,
        privateVulnerabilityReporting: false,
        immutableReleases: false,
      });

      const same = yield* writesDuring(stack.deploy(security(all), { force: true }));
      expect(same.writes).toEqual([]);

      const less = yield* writesDuring(
        stack.deploy(
          security({
            vulnerabilityAlerts: false,
            automatedSecurityFixes: false,
            immutableReleases: true,
          }),
        ),
      );
      expect(less.writes).toEqual([
        "DELETE /automated-security-fixes",
        "DELETE /vulnerability-alerts",
        "PUT /immutable-releases",
      ]);
      expect(less.result.secretScanningPushProtection).toEqual(true);

      const destroyed = yield* writesDuring(stack.destroy());
      expect(destroyed.writes).toEqual([]);
      expect(repository.immutable).toEqual(true);
    }),
);

test.provider("actions permissions: writes only the half that differs", (stack) =>
  Effect.gen(function* () {
    yield* stack.destroy();
    repository = off();
    const actions = (shaPinningRequired: boolean) =>
      GitHub.ActionsPermissions("Actions", {
        ...scope,
        enabled: true,
        allowedActions: "all",
        shaPinningRequired,
        defaultWorkflowPermissions: "read",
        canApprovePullRequestReviews: false,
      });

    const token = yield* writesDuring(stack.deploy(actions(false)));
    expect(token.writes).toEqual(["PUT /actions/permissions/workflow"]);
    const pinned = yield* writesDuring(stack.deploy(actions(true)));
    expect(pinned.writes).toEqual(["PUT /actions/permissions"]);
    expect(repository.actions.sha_pinning_required).toEqual(true);

    yield* stack.destroy();
  }),
);

// The login comes from configuration, as in CI, and the host from `baseUrl`.
const enterprise = Test.make({
  providers: GitHub.providers({ baseUrl: `http://localhost:${server.port}` }).pipe(
    Layer.provide(
      ConfigProvider.layer(
        ConfigProvider.fromEnv({ env: { CI: "true", GH_ENTERPRISE_TOKEN: "ghp_offline" } }),
      ),
    ),
  ),
});

for (const [login, suite] of [
  ["a provided login", test],
  ["the login from configuration, on `baseUrl`", enterprise.test],
] as const) {
  suite.provider(`providers: upstream's resources and ours use ${login}`, (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      repository = off();
      variables = new Map();
      const both = Effect.gen(function* () {
        yield* GitHub.Variable("Region", { ...scope, name: "REGION", value: "us-east-1" });
        yield* GitHub.SecuritySettings("Security", { ...scope, immutableReleases: true });
      });

      const deployed = yield* writesDuring(stack.deploy(both));
      expect(deployed.writes.toSorted()).toEqual([
        "POST /actions/variables",
        "PUT /immutable-releases",
      ]);

      const destroyed = yield* writesDuring(stack.destroy());
      expect(destroyed.writes).toEqual(["DELETE /actions/variables/REGION"]);
    }),
  );
}

it("replaces no upstream export but `providers`", () => {
  const ours: Readonly<Record<string, unknown>> = GitHub;
  const replaced = Object.entries(Upstream).flatMap(([name, value]) =>
    ours[name] === value ? [] : [name],
  );
  expect(replaced).toEqual(["providers"]);
});
