import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Sentry from "@thomasfosterau/alchemy-sentry";
import { Credentials } from "@thomasfosterau/alchemy-sentry/Credentials";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";

// Offline suite: runs the providers against an in-memory stand-in for the
// Sentry API, to count the requests a deploy makes. It mirrors Sentry's
// behaviour only as far as these tests need.

const ORGANIZATION = "acme";
const requests: string[] = [];
const projects = new Map<string, { id: string; slug: string; name: string; teams: string[] }>();

const json = (body: unknown, status = 200) => Response.json(body, { status });

const present = (project: { id: string; slug: string; name: string; teams: string[] }) => ({
  id: project.id,
  slug: project.slug,
  name: project.name,
  platform: "node",
  dateCreated: "2026-12-01T00:00:00Z",
  teams: project.teams.map((slug) => ({ id: slug, slug, name: slug })),
});

const server = Bun.serve({
  port: 0,
  async fetch(request) {
    const url = new URL(request.url);
    requests.push(`${request.method} ${url.pathname}`);
    const team = url.pathname.match(/^\/api\/0\/teams\/([^/]+)\/([^/]+)\/projects\/$/);
    const projectTeam = team?.[2];
    if (projectTeam && request.method === "POST") {
      const body = (await request.json()) as { name: string; slug: string };
      const project = { id: String(projects.size + 1), ...body, teams: [projectTeam] };
      projects.set(project.slug, project);
      return json(present(project), 201);
    }
    const match = url.pathname.match(
      /^\/api\/0\/projects\/([^/]+)\/([^/]+)\/(?:teams\/([^/]+)\/)?$/,
    );
    const projectSlug = match?.[2];
    const project =
      match?.[1] === ORGANIZATION && projectSlug !== undefined
        ? projects.get(projectSlug)
        : undefined;
    if (!project) return json({ detail: "The requested resource does not exist" }, 404);
    const teamSlug = match?.[3];
    if (teamSlug && request.method === "POST") project.teams.push(teamSlug);
    else if (teamSlug && request.method === "DELETE")
      project.teams = project.teams.filter((slug) => slug !== teamSlug);
    else if (request.method === "PUT") Object.assign(project, await request.json());
    else if (request.method === "DELETE") projects.delete(project.slug);
    return json(present(project));
  },
});

// Credentials are provided as a layer, not read from the environment, so the
// suite runs the same beside the live one.
const { test } = Test.make({
  providers: Sentry.providers().pipe(
    Layer.provide(
      Layer.succeed(
        Credentials,
        Effect.succeed({
          apiKey: Redacted.make("sntrys_offline"),
          apiBaseUrl: `http://localhost:${server.port}`,
        }),
      ),
    ),
  ),
});

const tags = ["provider:sentry", "offline"];

/** Requests made while running `effect`. */
const requestsDuring = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const before = requests.length;
    const result = yield* effect;
    return { result, requests: requests.slice(before) };
  });

test.provider(
  "project: a reconcile with nothing to change reads the project once",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const project = (teams: string[]) =>
        Sentry.Project("Project", {
          organization: ORGANIZATION,
          slug: "api",
          name: "api",
          platform: "node",
          teams,
        });
      yield* stack.deploy(project(["backend"]));

      // `force` reconciles a resource whose props haven't changed.
      const same = yield* requestsDuring(stack.deploy(project(["backend"]), { force: true }));
      expect(same.requests).toEqual(["GET /api/0/projects/acme/api/"]);

      // A write is read back, so the attributes show what Sentry holds.
      const added = yield* requestsDuring(stack.deploy(project(["backend", "web"])));
      expect(added.requests).toEqual([
        "GET /api/0/projects/acme/api/",
        "POST /api/0/projects/acme/api/teams/web/",
        "GET /api/0/projects/acme/api/",
      ]);
      expect(added.result.teams).toEqual(["backend", "web"]);

      yield* stack.destroy();
      expect(projects.size).toEqual(0);
    }),
  { tags },
);
