import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as PostHog from "@thomasfosterau/alchemy-posthog";
import { Credentials } from "@thomasfosterau/alchemy-posthog/Credentials";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";

// Offline suite: runs the providers against an in-memory stand-in for the
// PostHog API. It checks the request paths the SDK builds, that an
// unchanged redeploy sends no writes, and the soft-delete and hidden-secret
// handling. It mirrors PostHog's behaviour only as far as these tests need.

type Row = Record<string, unknown> & { id: string | number };

const PROJECT = "1";
const collections = new Map<string, Map<string, Row>>();
const writes: string[] = [];
let nextId = 1;

/** Collections PostHog soft-deletes: a deleted row still reads, marked `deleted`. */
const SOFT_DELETE = new Set(["actions", "cohorts", "insights", "annotations", "experiments"]);
/** Collections whose ids are UUIDs. */
const UUID_IDS = new Set([
  "surveys",
  "hog_functions",
  "batch_exports",
  "project_secret_api_keys",
  "endpoints",
]);

const collection = (name: string) => {
  let rows = collections.get(name);
  if (!rows) collections.set(name, (rows = new Map()));
  return rows;
};

const json = (body: unknown, status = 200) => Response.json(body, { status });

/** Tags as PostHog stores them on every tagged model: trimmed, lowercased, de-duplicated. */
const normaliseTags = (body: Record<string, unknown>) => {
  if (Array.isArray(body.tags)) {
    body.tags = [...new Set(body.tags.map((tag) => String(tag).trim().toLowerCase()))]
      .filter((tag) => tag !== "")
      .sort();
  }
  return body;
};

/** What a GET returns: hidden secrets masked, as PostHog does. */
const present = (name: string, row: Row): Row => {
  const out = structuredClone(row);
  if (name === "hog_functions") {
    const schema = (out.inputs_schema ?? []) as { key: string; secret?: boolean }[];
    const inputs = (out.inputs ?? {}) as Record<string, unknown>;
    for (const { key, secret } of schema)
      if (secret && key in inputs) inputs[key] = { secret: true };
  }
  if (name === "batch_exports") {
    const config = (out.destination as { config?: Record<string, unknown> } | undefined)?.config;
    if (config) delete config.aws_secret_access_key;
  }
  if (name === "project_secret_api_keys") delete out.value;
  return out;
};

/** The project `PROJECT`, as its tokens endpoints show it. */
const ORGANIZATION = "0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b";
const projectRow = {
  exists: true,
  api_token: "phc_first",
  secret_api_token: "phs_first" as string | null,
  secret_api_token_backup: null as string | null,
};
const nextToken = (prefix: string) => `${prefix}_${crypto.randomUUID().replaceAll("-", "")}`;

/** The project and environment endpoints ProjectTokens calls, or `undefined`. */
const projectTokens = (request: Request, url: URL): Response | undefined => {
  const project = url.pathname.match(
    /^\/api\/organizations\/([^/]+)\/projects\/(\d+)\/(reset_token\/)?$/,
  );
  const environment = url.pathname.match(
    /^\/api\/projects\/(\d+)\/environments\/(\d+)\/(rotate_secret_token\/)?$/,
  );
  const match = project ?? environment;
  if (!match) return undefined;
  const [, rawScope, id, action] = match;
  if (rawScope === undefined || id === undefined) {
    return json({ detail: "Not found." }, 404);
  }
  const scope = decodeURIComponent(rawScope);
  const known = project
    ? (scope === "@current" || scope === ORGANIZATION) && id === PROJECT
    : scope === PROJECT && id === PROJECT;
  if (!known || !projectRow.exists) return json({ detail: "Not found." }, 404);
  if (request.method === "PATCH" && action) {
    writes.push(`PATCH ${action.slice(0, -1)}`);
    if (action === "reset_token/") projectRow.api_token = nextToken("phc");
    else {
      projectRow.secret_api_token_backup = projectRow.secret_api_token;
      projectRow.secret_api_token = nextToken("phs");
    }
  } else if (request.method !== "GET" || action) {
    return json({ detail: "Method not allowed." }, 405);
  }
  const { exists: _, ...tokens } = projectRow;
  return json({
    id: Number(PROJECT),
    uuid: "0193a1b2-c3d4-7e5f-8a9b-000000000001",
    organization: ORGANIZATION,
    name: "Default project",
    api_token: tokens.api_token,
    // The project endpoints don't show the secret tokens; environments do.
    ...(environment ? tokens : {}),
  });
};

const server = Bun.serve({
  port: 0,
  async fetch(request) {
    const url = new URL(request.url);
    const tokens = projectTokens(request, url);
    if (tokens) return tokens;
    const match = url.pathname.match(/^\/api\/projects\/(\d+)\/([a-z_]+)\/(?:([^/]+)\/)?$/);
    if (!match || match[1] !== PROJECT) return json({ detail: "Not found." }, 404);
    const [, , name, id] = match;
    if (name === undefined) return json({ detail: "Not found." }, 404);
    const rows = collection(name);
    const body =
      request.method === "POST" || request.method === "PATCH"
        ? normaliseTags((await request.json()) as Record<string, unknown>)
        : {};
    if (request.method !== "GET") writes.push(`${request.method} ${name}${id ? `/${id}` : ""}`);

    if (!id && request.method === "GET") {
      const search = url.searchParams.get("search");
      const results = [...rows.values()]
        .filter((row) => !(name === "hog_functions" && row.deleted))
        .filter((row) => {
          const title = row.name ?? row.label;
          return !search || (typeof title === "string" && title.includes(search));
        })
        .map((row) => present(name, row));
      return json({ count: results.length, next: null, previous: null, results });
    }
    if (!id && request.method === "POST") {
      const rowId = UUID_IDS.has(name) ? crypto.randomUUID() : nextId++;
      const row: Row = { ...body, id: rowId, deleted: false, created_at: new Date().toISOString() };
      // Endpoints are addressed by name.
      const key = name === "endpoints" ? String(body.name) : String(rowId);
      if (name === "endpoints") row.current_version = 1;
      if (name === "insights") row.short_id = `s${rowId}`;
      if (name === "project_secret_api_keys") {
        row.value = `phs_${crypto.randomUUID().replaceAll("-", "")}`;
        row.mask_value = "phs_...";
      }
      rows.set(key, row);
      // Create is the one response that carries a secret key's value.
      return json(name === "project_secret_api_keys" ? row : present(name, row), 201);
    }

    if (id === undefined) return json({ detail: "Not found." }, 404);
    const row = rows.get(id);
    if (!row || (row.deleted && !SOFT_DELETE.has(name))) return json({ detail: "Not found." }, 404);
    if (request.method === "GET") return json(present(name, row));
    if (request.method === "PATCH") {
      if (name === "endpoints" && body.query !== undefined) {
        row.current_version = Number(row.current_version) + 1;
      }
      Object.assign(row, body);
      return json(present(name, row));
    }
    if (request.method === "DELETE") {
      if (SOFT_DELETE.has(name)) return json({ detail: "Use PATCH deleted." }, 405);
      rows.delete(id);
      return new Response(null, { status: 204 });
    }
    return json({ detail: "Method not allowed." }, 405);
  },
});

// Credentials are provided as a layer, not read from the environment, so the
// suite runs the same beside the live one.
const OfflineCredentials = Layer.succeed(
  Credentials,
  Effect.succeed({
    apiKey: Redacted.make("phx_offline"),
    apiBaseUrl: `http://localhost:${server.port}`,
  }),
);

const { test } = Test.make({
  providers: PostHog.providers().pipe(Layer.provide(OfflineCredentials)),
});

const tags = ["provider:posthog", "offline"];

/** Writes made while running `effect`. */
const writesDuring = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const before = writes.length;
    const result = yield* effect;
    return { result, writes: writes.slice(before) };
  });

test.provider(
  "action: create, redeploy without writes, update, soft-delete",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const props = {
        project: PROJECT,
        name: "Viewed pricing",
        steps: [{ event: "$pageview", url: "/pricing" }],
      };
      const created = yield* stack.deploy(PostHog.Action("Action", props));
      expect(created.name).toEqual("Viewed pricing");

      const same = yield* writesDuring(stack.deploy(PostHog.Action("Action", props)));
      expect(same.writes).toEqual([]);

      const updated = yield* writesDuring(
        stack.deploy(PostHog.Action("Action", { ...props, description: "Pricing page views" })),
      );
      expect(updated.writes).toEqual([`PATCH actions/${created.id}`]);

      yield* stack.destroy();
      const row = collection("actions").get(String(created.id));
      expect(row?.deleted).toBe(true);
    }),
  { tags },
);

test.provider(
  "dashboard: tags that differ only in case, padding or repeats are not drift",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const props = { project: PROJECT, name: "Growth", tags: [" Growth", "growth", "KPIs"] };
      const { result: created, writes: creation } = yield* writesDuring(
        stack.deploy(PostHog.Dashboard("Dashboard", props)),
      );
      // The create already set the tags; a PATCH would mean they read as drift.
      expect(creation).toEqual(["POST dashboards"]);
      expect(collection("dashboards").get(String(created.id))?.tags).toEqual(["growth", "kpis"]);

      const same = yield* writesDuring(stack.deploy(PostHog.Dashboard("Dashboard", props)));
      expect(same.writes).toEqual([]);

      const retagged = yield* writesDuring(
        stack.deploy(PostHog.Dashboard("Dashboard", { ...props, tags: ["growth"] })),
      );
      expect(retagged.writes).toEqual([`PATCH dashboards/${created.id}`]);
      yield* stack.destroy();
    }),
  { tags },
);

test.provider(
  "feature flag: removing variants, payloads and a condition's variant is applied",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const base = { project: PROJECT, key: "pricing-page" };
      const created = yield* stack.deploy(
        PostHog.FeatureFlag("Flag", {
          ...base,
          conditions: [{ rolloutPercentage: 100, variant: "test" }],
          variants: [
            { key: "control", rolloutPercentage: 50 },
            { key: "test", rolloutPercentage: 50 },
          ],
          payloads: { test: { discount: 20 } },
        }),
      );
      const boolean = yield* writesDuring(stack.deploy(PostHog.FeatureFlag("Flag", base)));
      expect(boolean.writes).toEqual([`PATCH feature_flags/${created.id}`]);
      expect(collection("feature_flags").get(String(created.id))?.filters).toEqual({
        groups: [{ properties: [], rollout_percentage: 100 }],
      });

      const same = yield* writesDuring(stack.deploy(PostHog.FeatureFlag("Flag", base)));
      expect(same.writes).toEqual([]);
      yield* stack.destroy();
    }),
  { tags },
);

test.provider(
  "insight: removing a breakdown from the query is applied",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const source = { kind: "TrendsQuery", series: [{ kind: "EventsNode", event: "$pageview" }] };
      const insight = (breakdown: boolean) =>
        PostHog.Insight("Insight", {
          project: PROJECT,
          name: "Views",
          query: {
            kind: "InsightVizNode",
            source: breakdown
              ? { ...source, breakdownFilter: { breakdown: "$browser", breakdown_type: "event" } }
              : source,
          } as PostHog.InsightQuery,
        });
      const created = yield* stack.deploy(insight(true));
      const removed = yield* writesDuring(stack.deploy(insight(false)));
      expect(removed.writes).toEqual([`PATCH insights/${created.id}`]);
      const stored = collection("insights").get(String(created.id))?.query as {
        source: Record<string, unknown>;
      };
      expect(stored.source.breakdownFilter).toBeUndefined();
      const same = yield* writesDuring(stack.deploy(insight(false)));
      expect(same.writes).toEqual([]);
      yield* stack.destroy();
    }),
  { tags },
);

test.provider(
  "survey: a field removed from a question is applied",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const survey = (description: boolean) =>
        PostHog.Survey("Survey", {
          project: PROJECT,
          name: "Next feature",
          questions: [
            {
              type: "open",
              question: "What should we build next?",
              ...(description ? { description: "One idea is enough." } : {}),
            },
          ],
        });
      const created = yield* stack.deploy(survey(true));
      const removed = yield* writesDuring(stack.deploy(survey(false)));
      expect(removed.writes).toEqual([`PATCH surveys/${created.id}`]);
      expect(collection("surveys").get(created.id)?.questions).toEqual([
        { type: "open", question: "What should we build next?" },
      ]);
      const same = yield* writesDuring(stack.deploy(survey(false)));
      expect(same.writes).toEqual([]);
      yield* stack.destroy();
    }),
  { tags },
);

test.provider(
  "insight: attaches to a dashboard by id",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const query = {
        kind: "InsightVizNode",
        source: { kind: "TrendsQuery", series: [{ kind: "EventsNode", event: "$pageview" }] },
      } as PostHog.InsightQuery;
      const insight = yield* stack.deploy(
        PostHog.Insight("Insight", { project: PROJECT, name: "Views", query, dashboards: [7] }),
      );
      expect(insight.dashboards).toEqual([7]);
      const again = yield* writesDuring(
        stack.deploy(
          PostHog.Insight("Insight", { project: PROJECT, name: "Views", query, dashboards: [7] }),
        ),
      );
      expect(again.writes).toEqual([]);
      yield* stack.destroy();
    }),
  { tags },
);

test.provider(
  "hog function: a hidden secret input is re-sent only when it changes",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const props = (token: string) => ({
        project: PROJECT,
        name: "Webhook",
        hog: "fetch(inputs.url, { headers: { Authorization: inputs.token } })",
        inputsSchema: [
          { key: "url", type: "string" as const, label: "URL" },
          { key: "token", type: "string" as const, label: "Token", secret: true },
        ],
        inputs: { url: "https://example.com", token: Redacted.make(token) },
      });
      const created = yield* stack.deploy(PostHog.HogFunction("Fn", props("one")));
      expect(created.type).toEqual("destination");
      // PostHog gets the revealed value; the attributes keep only a digest.
      const row = () => collection("hog_functions").get(created.id)!;
      expect((row().inputs as Record<string, unknown>).token).toEqual({ value: "one" });
      expect(Object.keys(created.inputDigests ?? {}).sort()).toEqual(["token", "url"]);
      expect(JSON.stringify(created.inputDigests)).not.toContain("one");

      const same = yield* writesDuring(stack.deploy(PostHog.HogFunction("Fn", props("one"))));
      expect(same.writes).toEqual([]);

      const rotated = yield* writesDuring(stack.deploy(PostHog.HogFunction("Fn", props("two"))));
      expect(rotated.writes).toEqual([`PATCH hog_functions/${created.id}`]);
      expect((row().inputs as Record<string, unknown>).token).toEqual({ value: "two" });
      expect(rotated.result.inputDigests?.token).not.toEqual(created.inputDigests?.token);
      expect(rotated.result.inputDigests?.url).toEqual(created.inputDigests?.url);

      // Dropping an input, even a hidden one, sends the inputs without it.
      const { token: _, ...withoutToken } = props("two").inputs;
      const dropped = yield* writesDuring(
        stack.deploy(PostHog.HogFunction("Fn", { ...props("two"), inputs: withoutToken })),
      );
      expect(dropped.writes).toEqual([`PATCH hog_functions/${created.id}`]);
      expect(Object.keys(row().inputs as object)).toEqual(["url"]);
      expect(Object.keys(dropped.result.inputDigests ?? {})).toEqual(["url"]);

      yield* stack.destroy();
      expect(collection("hog_functions").get(created.id)?.deleted).toBe(true);
    }),
  { tags },
);

test.provider(
  "hog function: without a recorded digest, a hidden input is re-sent once",
  () =>
    Effect.gen(function* () {
      const provider = yield* PostHog.HogFunction.Provider;
      const news = {
        project: PROJECT,
        name: "Upgraded",
        hog: "return event",
        inputsSchema: [{ key: "token", type: "string" as const, label: "Token", secret: true }],
        inputs: { token: Redacted.make("kept") },
      };
      const reconcile = (output: PostHog.HogFunctionAttributes | undefined) =>
        writesDuring(
          provider.reconcile({
            id: "Upgraded",
            fqn: "Upgraded",
            instanceId: "test",
            news,
            olds: undefined,
            output,
          } as unknown as Parameters<typeof provider.reconcile>[0]),
        );
      const created = yield* reconcile(undefined);
      // State written before digests existed: one re-send, then none.
      const upgraded = yield* reconcile({ ...created.result, inputDigests: undefined });
      expect(upgraded.writes).toEqual([`PATCH hog_functions/${created.result.id}`]);
      const settled = yield* reconcile(upgraded.result);
      expect(settled.writes).toEqual([]);
    }).pipe(
      Effect.provide(PostHog.HogFunctionProvider()),
      Effect.provide(OfflineCredentials),
      Effect.provide(FetchHttpClient.layer),
    ),
  { tags },
);

test.provider(
  "project secret API key: keeps the value shown at creation",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const created = yield* stack.deploy(
        PostHog.ProjectSecretApiKey("Key", { project: PROJECT, scopes: ["endpoint:read"] }),
      );
      const value = created.value ? Redacted.value(created.value) : undefined;
      expect(value).toMatch(/^phs_/);

      const rescoped = yield* stack.deploy(
        PostHog.ProjectSecretApiKey("Key", {
          project: PROJECT,
          scopes: ["endpoint:read", "feature_flag:read"],
        }),
      );
      expect(rescoped.value ? Redacted.value(rescoped.value) : undefined).toEqual(value);
      expect(rescoped.scopes.sort()).toEqual(["endpoint:read", "feature_flag:read"]);

      yield* stack.destroy();
      expect(collection("project_secret_api_keys").has(created.id)).toBe(false);
    }),
  { tags },
);

test.provider(
  "batch export: hidden destination credentials don't cause drift",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const props = (secret: string) => ({
        project: PROJECT,
        name: "Events to S3",
        interval: "hour" as const,
        destination: {
          type: "AwsS3" as const,
          integration_id: 1,
          config: { bucket_name: "exports", region: "eu-west-1", prefix: "events/" },
        },
        credentials: {
          aws_access_key_id: Redacted.make("AKIA"),
          aws_secret_access_key: Redacted.make(secret),
        },
      });
      const created = yield* stack.deploy(PostHog.BatchExport("Export", props("one")));
      expect(created.destinationType).toEqual("AwsS3");
      const config = () =>
        (collection("batch_exports").get(created.id)!.destination as { config: object }).config;
      expect(config()).toMatchObject({ bucket_name: "exports", aws_secret_access_key: "one" });
      expect(JSON.stringify(created.destinationDigests)).not.toContain("one");

      const same = yield* writesDuring(stack.deploy(PostHog.BatchExport("Export", props("one"))));
      expect(same.writes).toEqual([]);

      const rotated = yield* writesDuring(
        stack.deploy(PostHog.BatchExport("Export", props("two"))),
      );
      expect(rotated.writes).toEqual([`PATCH batch_exports/${created.id}`]);
      expect(config()).toMatchObject({ aws_secret_access_key: "two" });

      yield* stack.destroy();
      expect(collection("batch_exports").has(created.id)).toBe(false);
    }),
  { tags },
);

test.provider(
  "endpoint: a query change publishes a new version; a name change replaces",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const query = (sql: string) => ({ kind: "HogQLQuery", query: sql });
      const first = yield* stack.deploy(
        PostHog.Endpoint("Endpoint", { project: PROJECT, name: "wau", query: query("select 1") }),
      );
      expect(first.version).toEqual(1);

      const same = yield* writesDuring(
        stack.deploy(
          PostHog.Endpoint("Endpoint", { project: PROJECT, name: "wau", query: query("select 1") }),
        ),
      );
      expect(same.writes).toEqual([]);

      const second = yield* stack.deploy(
        PostHog.Endpoint("Endpoint", { project: PROJECT, name: "wau", query: query("select 2") }),
      );
      expect(second.id).toEqual(first.id);
      expect(second.version).toEqual(2);

      const renamed = yield* stack.deploy(
        PostHog.Endpoint("Endpoint", { project: PROJECT, name: "dau", query: query("select 2") }),
      );
      expect(renamed.id).not.toEqual(first.id);
      expect(collection("endpoints").has("wau")).toBe(false);

      yield* stack.destroy();
      expect(collection("endpoints").size).toEqual(0);
    }),
  { tags },
);

test.provider(
  "experiment: created as a draft, soft-deleted",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const props = { project: PROJECT, name: "Checkout", featureFlagKey: "checkout-test" };
      const created = yield* stack.deploy(PostHog.Experiment("Experiment", props));
      const row = collection("experiments").get(String(created.id));
      expect(row?.feature_flag_key).toEqual("checkout-test");
      expect(row?.start_date).toBeUndefined();

      const same = yield* writesDuring(stack.deploy(PostHog.Experiment("Experiment", props)));
      expect(same.writes).toEqual([]);

      yield* stack.destroy();
      expect(collection("experiments").get(String(created.id))?.deleted).toBe(true);
    }),
  { tags },
);

test.provider(
  "annotation: tracked by id, soft-deleted",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const props = { project: PROJECT, content: "Released v2", date: "2026-12-01T09:00:00Z" };
      const created = yield* stack.deploy(PostHog.Annotation("Release", props));
      const same = yield* writesDuring(stack.deploy(PostHog.Annotation("Release", props)));
      expect(same.writes).toEqual([]);
      yield* stack.destroy();
      expect(collection("annotations").get(String(created.id))?.deleted).toBe(true);
    }),
  { tags },
);

test.provider(
  "project tokens: rotates only when a version goes up",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const deploy = (props: Omit<PostHog.ProjectTokensProps, "project">) =>
        writesDuring(stack.deploy(PostHog.ProjectTokens("Tokens", { project: PROJECT, ...props })));

      // The first deploy is a baseline, even with versions set.
      const first = yield* deploy({ projectTokenVersion: 1, secretTokenVersion: 1 });
      expect(first.writes).toEqual([]);
      expect(first.result.organization).toEqual(ORGANIZATION);
      expect(first.result.apiToken).toEqual("phc_first");
      expect(Redacted.isRedacted(first.result.secretApiToken)).toBe(true);
      expect(Redacted.value(first.result.secretApiToken!)).toEqual("phs_first");
      expect(first.result.secretApiTokenBackup).toBeUndefined();

      const same = yield* deploy({ projectTokenVersion: 1, secretTokenVersion: 1 });
      expect(same.writes).toEqual([]);

      const secret = yield* deploy({ projectTokenVersion: 1, secretTokenVersion: 2 });
      expect(secret.writes).toEqual(["PATCH rotate_secret_token"]);
      expect(Redacted.value(secret.result.secretApiToken!)).not.toEqual("phs_first");
      expect(Redacted.isRedacted(secret.result.secretApiTokenBackup)).toBe(true);
      expect(Redacted.value(secret.result.secretApiTokenBackup!)).toEqual("phs_first");
      expect(secret.result.apiToken).toEqual("phc_first");

      // Lowering a version rotates nothing.
      const lowered = yield* deploy({ projectTokenVersion: 0, secretTokenVersion: 2 });
      expect(lowered.writes).toEqual([]);

      const project = yield* deploy({ projectTokenVersion: 3, secretTokenVersion: 2 });
      expect(project.writes).toEqual(["PATCH reset_token"]);
      expect(project.result.apiToken).not.toEqual("phc_first");
      expect(project.result.apiToken).toMatch(/^phc_/);

      // Removing the resource leaves the project and its tokens alone.
      yield* stack.destroy();
      expect(projectRow.exists).toBe(true);
      expect(projectRow.api_token).toEqual(project.result.apiToken);
    }),
  { tags },
);

test.provider(
  "project tokens: a missing project reads as undefined",
  () =>
    Effect.gen(function* () {
      const provider = yield* PostHog.ProjectTokens.Provider;
      const output: PostHog.ProjectTokensAttributes = {
        project: PROJECT,
        organization: ORGANIZATION,
        apiToken: "phc_old",
        secretApiToken: undefined,
        secretApiTokenBackup: undefined,
        projectTokenVersion: undefined,
        secretTokenVersion: undefined,
      };
      const read = (attrs: PostHog.ProjectTokensAttributes) =>
        provider.read!({
          id: "Tokens",
          fqn: "Tokens",
          instanceId: "test",
          olds: { project: attrs.project },
          output: attrs,
        });

      expect((yield* read(output))?.apiToken).toMatch(/^phc_/);
      expect(yield* read({ ...output, project: "404" })).toBeUndefined();
      projectRow.exists = false;
      try {
        expect(yield* read(output)).toBeUndefined();
      } finally {
        projectRow.exists = true;
      }
    }).pipe(
      Effect.provide(PostHog.ProjectTokensProvider()),
      Effect.provide(OfflineCredentials),
      Effect.provide(FetchHttpClient.layer),
    ),
  { tags },
);
