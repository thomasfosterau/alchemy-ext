import * as Endpoints from "@distilled.cloud/posthog/endpoints";
import { unownedUnlessPrevious } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import { dropsNestedValue, isSubset, nameOrPhysical, sameTags } from "./internal.ts";
import type { Providers } from "./Providers.ts";

export interface EndpointProps {
  /**
   * ID of the project the endpoint belongs to, e.g. `project.id`. Changing
   * it triggers a replacement.
   */
  project: number | string;
  /**
   * Endpoint name: the last segment of its URL. Starts with a letter, then
   * letters, digits, `-` and `_`, at most 128 characters. Changing it
   * triggers a replacement, since callers use the URL.
   *
   * @default ${stack}-${id}-${stage}-${suffix}
   */
  name?: string;
  /**
   * The query the endpoint runs: a `HogQLQuery` (with `{variables}`) or an
   * insight query such as a `TrendsQuery`. Changing it publishes a new
   * version of the endpoint.
   */
  query: Record<string, unknown>;
  /** What the endpoint returns, shown in its OpenAPI spec. */
  description?: string;
  /**
   * Whether the endpoint answers requests.
   *
   * @default true
   */
  active?: boolean;
  /** How old a cached result may be, in seconds, before the query runs again. */
  dataFreshnessSeconds?: number;
  /** Materialize the query into a warehouse table that refreshes on a schedule. */
  materialized?: boolean;
  /** Tags on the endpoint. */
  tags?: string[];
}

export interface EndpointAttributes {
  /** Endpoint ID (a UUID). */
  id: string;
  /** ID of the project the endpoint belongs to. */
  project: string;
  /** Endpoint name. */
  name: string;
  /** Full URL to `GET` or `POST` with a personal or project secret API key. */
  url: string | undefined;
  /** Path of the endpoint under the PostHog host. */
  path: string | undefined;
  /** Current version number. Each query change adds a version. */
  version: number | undefined;
}

export type Endpoint = Resource<
  "PostHog.Endpoint",
  EndpointProps,
  EndpointAttributes,
  never,
  Providers,
  EndpointLookup
>;

/** Props for {@link Endpoint.lookup}: find an endpoint by name. */
export interface EndpointLookup {
  /** ID of the project the endpoint belongs to. */
  project: number | string;
  /** Endpoint name. */
  name: string;
}

/** PostHog returned an endpoint without its id. */
export class EndpointUnexpectedResponse extends Data.TaggedError("EndpointUnexpectedResponse")<{
  readonly message: string;
}> {}

/**
 * A PostHog endpoint: a saved query served as an HTTP API, so an app or a
 * customer-facing dashboard can read analytics without running SQL itself.
 * Call it with a project secret API key (see `PostHog.ProjectSecretApiKey`)
 * or a personal API key.
 *
 * Changing the query publishes a new version; callers get the current
 * version unless they ask for another. Deleting the resource deletes the
 * endpoint.
 * @see https://posthog.com/docs/endpoints
 *
 * ### Creating an Endpoint
 * **Example:** Weekly active users, cached for an hour
 * ```typescript
 * const wau = yield* PostHog.Endpoint("WeeklyActiveUsers", {
 *   project: project.id,
 *   name: "weekly-active-users",
 *   dataFreshnessSeconds: 3600,
 *   query: {
 *     kind: "HogQLQuery",
 *     query: "select count(distinct person_id) from events where timestamp > now() - interval 7 day",
 *   },
 * });
 * ```
 *
 * **Example:** A parameterised query
 * ```typescript
 * yield* PostHog.Endpoint("Pageviews", {
 *   project: project.id,
 *   name: "pageviews-for-path",
 *   query: {
 *     kind: "HogQLQuery",
 *     query: "select count() from events where event = '$pageview' and properties.$pathname = {variables.path}",
 *   },
 * });
 * ```
 *
 * @resource
 * @product Endpoints
 */
export const Endpoint = Resource<Endpoint>("PostHog.Endpoint");

const toAttrs = Effect.fn(function* (
  project: string,
  endpoint: Endpoints.EndpointResponse | Endpoints.EndpointVersionResponse,
) {
  if (endpoint.id === undefined || endpoint.name === undefined) {
    return yield* new EndpointUnexpectedResponse({
      message: `PostHog returned an endpoint without an id or name in project ${project}`,
    });
  }
  return {
    id: endpoint.id,
    project,
    name: endpoint.name,
    url: endpoint.url ?? undefined,
    path: endpoint.endpoint_path,
    version: endpoint.current_version,
  } satisfies EndpointAttributes;
});

export const EndpointProvider = () =>
  Provider.effect(
    Endpoint,
    Effect.gen(function* () {
      const create = yield* Endpoints.createEndpoint;
      const get = yield* Endpoints.getEndpoint;
      const patch = yield* Endpoints.updateEndpointsPartial;
      const del = yield* Endpoints.endpointsDestroy;

      // Names are unique among live endpoints in a project.
      const getByName = (project: string, name: string) =>
        get({ project_id: project, name }).pipe(
          Effect.catchTag("NotFound", () => Effect.undefined),
        );

      const desiredBody = (props: EndpointProps) => ({
        query: props.query,
        description: props.description ?? "",
        is_active: props.active ?? true,
        ...(props.dataFreshnessSeconds !== undefined
          ? { data_freshness_seconds: props.dataFreshnessSeconds }
          : {}),
        ...(props.materialized !== undefined ? { is_materialized: props.materialized } : {}),
        ...(props.tags !== undefined ? { tags: props.tags } : {}),
      });

      const inSync = (
        body: ReturnType<typeof desiredBody>,
        endpoint: Endpoints.EndpointVersionResponse,
      ) => {
        const { tags, ...rest } = body;
        return isSubset(rest, endpoint) && sameTags(tags, endpoint.tags);
      };

      return {
        stables: ["id", "project", "name"],
        diff: Effect.fn(function* ({ id, instanceId, news, output }) {
          if (!isResolved(news) || !output) return undefined;
          if (
            String(news.project) !== output.project ||
            (yield* nameOrPhysical(news.name, id, instanceId)) !== output.name
          ) {
            return { action: "replace" } as const;
          }
          return undefined;
        }),
        read: Effect.fn(function* ({ id, instanceId, olds, output, previous }) {
          if (output) {
            const endpoint = yield* getByName(output.project, output.name);
            return endpoint?.id === output.id
              ? yield* toAttrs(output.project, endpoint)
              : undefined;
          }
          if (!olds) return undefined;
          const project = String(olds.project);
          const endpoint = yield* getByName(
            project,
            yield* nameOrPhysical(olds.name, id, instanceId),
          );
          if (!endpoint) return undefined;
          return unownedUnlessPrevious(yield* toAttrs(project, endpoint), previous, "id");
        }),
        reconcile: Effect.fn(function* ({ id, instanceId, news, olds }) {
          const project = String(news.project);
          const name = yield* nameOrPhysical(news.name, id, instanceId);
          const body = desiredBody(news);

          // Observe — by name, the endpoint's identity.
          const endpoint = yield* getByName(project, name);

          // Ensure.
          if (!endpoint) {
            return yield* toAttrs(project, yield* create({ project_id: project, name, ...body }));
          }

          // Sync — a changed query becomes a new version. A value removed
          // inside a field since the last deploy is a change too.
          if (inSync(body, endpoint) && !dropsNestedValue(olds && desiredBody(olds), body)) {
            return yield* toAttrs(project, endpoint);
          }
          return yield* toAttrs(project, yield* patch({ project_id: project, name, ...body }));
        }),
        delete: Effect.fn(function* ({ output }) {
          yield* del({ project_id: output.project, name: output.name }).pipe(
            Effect.catchTag("NotFound", () => Effect.void),
          );
        }),
        lookup: Effect.fn(function* ({ project, name }) {
          const endpoint = yield* getByName(String(project), name);
          return endpoint ? yield* toAttrs(String(project), endpoint) : undefined;
        }),
      };
    }),
  );
