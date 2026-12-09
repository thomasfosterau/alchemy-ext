import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as PostHog from "@thomasfosterau/alchemy-posthog";
import * as Effect from "effect/Effect";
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

const server = Bun.serve({
  port: 0,
  async fetch(request) {
    const url = new URL(request.url);
    const match = url.pathname.match(/^\/api\/projects\/(\d+)\/([a-z_]+)\/(?:([^/]+)\/)?$/);
    if (!match || match[1] !== PROJECT) return json({ detail: "Not found." }, 404);
    const [, , name, id] = match;
    const rows = collection(name!);
    const body =
      request.method === "POST" || request.method === "PATCH"
        ? ((await request.json()) as Record<string, unknown>)
        : {};
    if (request.method !== "GET") writes.push(`${request.method} ${name}${id ? `/${id}` : ""}`);

    if (!id && request.method === "GET") {
      const search = url.searchParams.get("search");
      const results = [...rows.values()]
        .filter((row) => !(name === "hog_functions" && row.deleted))
        .filter((row) => !search || String(row.name ?? row.label ?? "").includes(search))
        .map((row) => present(name!, row));
      return json({ count: results.length, next: null, previous: null, results });
    }
    if (!id && request.method === "POST") {
      const rowId = UUID_IDS.has(name!) ? crypto.randomUUID() : nextId++;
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
      return json(name === "project_secret_api_keys" ? row : present(name!, row), 201);
    }

    const row = rows.get(id!);
    if (!row || (row.deleted && !SOFT_DELETE.has(name!)))
      return json({ detail: "Not found." }, 404);
    if (request.method === "GET") return json(present(name!, row));
    if (request.method === "PATCH") {
      if (name === "endpoints" && body.query !== undefined) {
        row.current_version = Number(row.current_version) + 1;
      }
      Object.assign(row, body);
      return json(present(name!, row));
    }
    if (request.method === "DELETE") {
      if (SOFT_DELETE.has(name!)) return json({ detail: "Use PATCH deleted." }, 405);
      rows.delete(id!);
      return new Response(null, { status: 204 });
    }
    return json({ detail: "Method not allowed." }, 405);
  },
});

// The providers resolve credentials from the environment. Point them at
// the stand-in, unless the live suite is running in this process.
const live = Boolean(process.env.POSTHOG_TEST_PROJECT_ID);
if (!live) {
  process.env.POSTHOG_API_KEY = "phx_offline";
  process.env.POSTHOG_HOST = `http://localhost:${server.port}`;
}

const { test } = Test.make({ providers: PostHog.providers() });

const tags = ["provider:posthog", "offline"];

/** Writes made while running `effect`. */
const writesDuring = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const before = writes.length;
    const result = yield* effect;
    return { result, writes: writes.slice(before) };
  });

test.provider.skipIf(live)(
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

test.provider.skipIf(live)(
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

test.provider.skipIf(live)(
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
        inputs: { url: "https://example.com", token },
      });
      const created = yield* stack.deploy(PostHog.HogFunction("Fn", props("one")));
      expect(created.type).toEqual("destination");

      const same = yield* writesDuring(stack.deploy(PostHog.HogFunction("Fn", props("one"))));
      expect(same.writes).toEqual([]);

      const rotated = yield* writesDuring(stack.deploy(PostHog.HogFunction("Fn", props("two"))));
      expect(rotated.writes).toEqual([`PATCH hog_functions/${created.id}`]);

      yield* stack.destroy();
      expect(collection("hog_functions").get(created.id)?.deleted).toBe(true);
    }),
  { tags },
);

test.provider.skipIf(live)(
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

test.provider.skipIf(live)(
  "batch export: hidden destination credentials don't cause drift",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const props = (secret: string) => ({
        project: PROJECT,
        name: "Events to S3",
        interval: "hour" as const,
        destination: {
          type: "S3",
          config: {
            bucket_name: "exports",
            region: "eu-west-1",
            prefix: "events/",
            aws_access_key_id: "AKIA",
            aws_secret_access_key: secret,
          },
        } as unknown as PostHog.BatchExportDestination,
      });
      const created = yield* stack.deploy(PostHog.BatchExport("Export", props("one")));
      expect(created.destinationType).toEqual("S3");

      const same = yield* writesDuring(stack.deploy(PostHog.BatchExport("Export", props("one"))));
      expect(same.writes).toEqual([]);

      const rotated = yield* writesDuring(
        stack.deploy(PostHog.BatchExport("Export", props("two"))),
      );
      expect(rotated.writes).toEqual([`PATCH batch_exports/${created.id}`]);

      yield* stack.destroy();
      expect(collection("batch_exports").has(created.id)).toBe(false);
    }),
  { tags },
);

test.provider.skipIf(live)(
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

test.provider.skipIf(live)(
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

test.provider.skipIf(live)(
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
