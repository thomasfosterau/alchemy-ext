import * as Sentry from "@distilled.cloud/sentry";
import { unownedUnlessPrevious } from "alchemy/AdoptPolicy";
import { deepEqual, isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import type { Providers } from "./Providers.ts";

export interface ClientKeyRateLimit {
  /** Events accepted per window. */
  count: number;
  /** Window length in seconds. */
  window: number;
}

export interface ClientKeyLoaderOptions {
  /** Load Session Replay with the JavaScript Loader. */
  hasReplay?: boolean;
  /** Load tracing with the JavaScript Loader. */
  hasPerformance?: boolean;
  /** Load the debug bundle and enable logging. */
  hasDebug?: boolean;
  /** Load User Feedback with the JavaScript Loader. */
  hasFeedback?: boolean;
  /** Load logs and metrics with the JavaScript Loader. */
  hasLogsAndMetrics?: boolean;
}

export interface ClientKeyProps {
  /**
   * Slug of the organization that owns the project. Changing it triggers a
   * replacement.
   */
  organization: string;
  /**
   * Slug of the project the key belongs to. Changing it triggers a
   * replacement (a new DSN).
   */
  project: string;
  /**
   * Name of the key, shown in the project's Client Keys settings.
   *
   * @default the resource's logical id
   */
  name?: string;
  /**
   * Whether the key accepts events. Deactivating a key makes Sentry drop
   * events sent with its DSN.
   *
   * @default true
   */
  isActive?: boolean;
  /**
   * Cap on events accepted with this key. `null` removes the limit;
   * `undefined` leaves whatever is set.
   */
  rateLimit?: ClientKeyRateLimit | null;
  /** JavaScript SDK version the Loader serves, e.g. `latest` or `8.x`. */
  browserSdkVersion?: string;
  /** Features the JavaScript Loader enables. */
  dynamicSdkLoaderOptions?: ClientKeyLoaderOptions;
}

export interface ClientKeyAttributes {
  /** ID of the key (its public key). */
  id: string;
  /** Name of the key. */
  name: string;
  /** Slug of the organization that owns the project. */
  organization: string;
  /** Slug of the project the key belongs to. */
  project: string;
  /** Numeric id of the project. */
  projectId: number;
  /** Whether the key accepts events. */
  isActive: boolean;
  /** Public DSN to configure Sentry SDKs with. Safe to ship to browsers. */
  dsn: string;
  /** DSN that includes the secret key, for legacy SDKs. */
  secretDsn: Redacted.Redacted<string>;
  /** URL of the JavaScript Loader script for this key. */
  loaderScript: string;
  /** Endpoint for Content Security Policy reports. */
  cspEndpoint: string;
  /** Endpoint for security reports. */
  securityEndpoint: string;
  /** Endpoint for minidump crash reports. */
  minidumpEndpoint: string;
  /** OpenTelemetry (OTLP/HTTP) traces endpoint. */
  otlpTracesEndpoint: string;
  /** OpenTelemetry (OTLP/HTTP) logs endpoint. */
  otlpLogsEndpoint: string;
  /** Rate limit for events sent with the key, or `null`. */
  rateLimit: ClientKeyRateLimit | null;
  /** JavaScript SDK version the Loader serves. */
  browserSdkVersion: string;
  /** Features the JavaScript Loader enables. */
  dynamicSdkLoaderOptions: Required<ClientKeyLoaderOptions>;
  /** When the key was created (ISO 8601). */
  dateCreated: string | null;
}

export type ClientKey = Resource<
  "Sentry.ClientKey",
  ClientKeyProps,
  ClientKeyAttributes,
  never,
  Providers
>;

/**
 * A Sentry client key: the DSN an application's SDK sends events with.
 * Several keys per project let you rotate a DSN, rate-limit one client, or
 * shut off a leaked key without touching the others.
 * @see https://docs.sentry.io/api/projects/create-a-new-client-key/
 *
 * ### Creating a Client Key
 * **Example:** DSN for an application
 * ```typescript
 * const project = yield* Sentry.Project("Api", {
 *   organization: "acme",
 *   teams: ["backend"],
 *   platform: "node",
 * });
 * const key = yield* Sentry.ClientKey("ApiKey", {
 *   organization: "acme",
 *   project: project.slug,
 * });
 * ```
 *
 * **Example:** Rate-limited key for a noisy client
 * ```typescript
 * const key = yield* Sentry.ClientKey("Browser", {
 *   organization: "acme",
 *   project: project.slug,
 *   name: "browser",
 *   rateLimit: { count: 1000, window: 3600 },
 * });
 * ```
 *
 * ### Using the DSN
 * **Example:** Pass the DSN to a Cloudflare Worker
 * ```typescript
 * yield* Cloudflare.Worker("Api", {
 *   main: "./src/worker.ts",
 *   vars: { SENTRY_DSN: key.dsn },
 * });
 * ```
 *
 * @resource
 * @product Client Key
 */
export const ClientKey = Resource<ClientKey>("Sentry.ClientKey");

type KeyResponse = Sentry.GetProjectKeyResponse;

const toAttrs = (organization: string, project: string, key: KeyResponse): ClientKeyAttributes => ({
  id: key.id,
  name: key.name,
  organization,
  project,
  projectId: key.projectId,
  isActive: key.isActive,
  dsn: key.dsn.public,
  secretDsn: Redacted.isRedacted(key.dsn.secret) ? key.dsn.secret : Redacted.make(key.dsn.secret),
  loaderScript: key.dsn.cdn,
  cspEndpoint: key.dsn.csp,
  securityEndpoint: key.dsn.security,
  minidumpEndpoint: key.dsn.minidump,
  otlpTracesEndpoint: key.dsn.otlp_traces,
  otlpLogsEndpoint: key.dsn.otlp_logs,
  rateLimit: key.rateLimit,
  browserSdkVersion: key.browserSdkVersion,
  dynamicSdkLoaderOptions: {
    hasReplay: key.dynamicSdkLoaderOptions.hasReplay,
    hasPerformance: key.dynamicSdkLoaderOptions.hasPerformance,
    hasDebug: key.dynamicSdkLoaderOptions.hasDebug,
    hasFeedback: key.dynamicSdkLoaderOptions.hasFeedback,
    hasLogsAndMetrics: key.dynamicSdkLoaderOptions.hasLogsAndMetrics,
  },
  dateCreated: key.dateCreated,
});

const loaderDelta = (desired: ClientKeyLoaderOptions | undefined, observed: KeyResponse) => {
  if (!desired) return undefined;
  const changed = (Object.keys(desired) as (keyof ClientKeyLoaderOptions)[]).some(
    (option) =>
      desired[option] !== undefined && desired[option] !== observed.dynamicSdkLoaderOptions[option],
  );
  return changed ? desired : undefined;
};

export const ClientKeyProvider = () =>
  Provider.effect(
    ClientKey,
    Effect.gen(function* () {
      const create = yield* Sentry.createProjectKey;
      const get = yield* Sentry.getProjectKey;
      const list = yield* Sentry.listProjectKeys;
      const update = yield* Sentry.updateProjectKey;
      const del = yield* Sentry.deleteProjectKey;

      const getById = (organization: string, project: string, keyId: string) =>
        get({
          organization_id_or_slug: organization,
          project_id_or_slug: project,
          key_id: keyId,
        }).pipe(Effect.catchTag("NotFound", () => Effect.undefined));

      // Keys have no client-chosen identifier, so without state the only
      // handle is the name. Names aren't unique in Sentry; take the first.
      const findByName = (organization: string, project: string, name: string) =>
        list({ organization_id_or_slug: organization, project_id_or_slug: project }).pipe(
          Effect.map((keys) => keys.find((key) => key.name === name)),
          Effect.catchTag("Forbidden", () => Effect.undefined),
        );

      return {
        stables: ["id", "organization", "project", "projectId", "dsn", "secretDsn"],
        diff: Effect.fn(function* ({ news, output }) {
          if (!isResolved(news)) return undefined;
          if (
            output &&
            (news.organization !== output.organization || news.project !== output.project)
          ) {
            return { action: "replace" } as const;
          }
          return undefined;
        }),
        read: Effect.fn(function* ({ id, olds, output, previous }) {
          if (output) {
            const key = yield* getById(output.organization, output.project, output.id);
            return key ? toAttrs(output.organization, output.project, key) : undefined;
          }
          if (!olds) return undefined;
          const key = yield* findByName(olds.organization, olds.project, olds.name ?? id);
          if (!key) return undefined;
          return unownedUnlessPrevious(
            toAttrs(olds.organization, olds.project, key),
            previous,
            "id",
          );
        }),
        reconcile: Effect.fn(function* ({ id, news, output }) {
          const { organization, project } = news;
          const name = news.name ?? id;
          const scope = { organization_id_or_slug: organization, project_id_or_slug: project };

          // Observe — the key in state, if it still exists.
          let key =
            output && output.organization === organization && output.project === project
              ? yield* getById(organization, project, output.id)
              : undefined;

          // Ensure — mint a new key.
          if (!key) {
            key = yield* create({
              ...scope,
              name,
              rateLimit: news.rateLimit ?? undefined,
            });
          }

          // Sync — name, active flag, rate limit and Loader settings.
          const isActive = news.isActive ?? true;
          const rateLimitChanged =
            news.rateLimit !== undefined && !deepEqual(news.rateLimit, key.rateLimit);
          const loader = loaderDelta(news.dynamicSdkLoaderOptions, key);
          const sdkChanged =
            news.browserSdkVersion !== undefined &&
            news.browserSdkVersion !== key.browserSdkVersion;
          if (
            key.name !== name ||
            key.isActive !== isActive ||
            rateLimitChanged ||
            loader ||
            sdkChanged
          ) {
            key = yield* update({
              ...scope,
              key_id: key.id,
              name,
              isActive,
              // `{}` clears the limit: the API treats empty count/window as none.
              ...(rateLimitChanged ? { rateLimit: news.rateLimit ?? {} } : {}),
              ...(loader ? { dynamicSdkLoaderOptions: loader } : {}),
              ...(sdkChanged ? { browserSdkVersion: news.browserSdkVersion } : {}),
            });
          }

          return toAttrs(organization, project, key);
        }),
        delete: Effect.fn(function* ({ output }) {
          yield* del({
            organization_id_or_slug: output.organization,
            project_id_or_slug: output.project,
            key_id: output.id,
          }).pipe(Effect.catchTag("NotFound", () => Effect.void));
        }),
      };
    }),
  );
