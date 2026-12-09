import * as Sentry from "@distilled.cloud/sentry";
import { unownedUnlessPrevious } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import type { Providers } from "./Providers.ts";

/** Events a service hook can receive. */
export type ServiceHookEvent = "event.alert" | "event.created";

export interface ServiceHookProps {
  /**
   * Slug of the organization that owns the project. Changing it triggers a
   * replacement.
   */
  organization: string;
  /**
   * Slug of the project whose events are sent. Changing it triggers a
   * replacement.
   */
  project: string;
  /** URL Sentry POSTs events to. */
  url: string;
  /**
   * Events to send: `event.created` for every event, `event.alert` for
   * events that fire an alert.
   */
  events: ServiceHookEvent[];
}

export interface ServiceHookAttributes {
  /** Service hook ID. */
  id: string;
  /** Slug of the organization that owns the project. */
  organization: string;
  /** Slug of the project. */
  project: string;
  /** URL Sentry POSTs events to. */
  url: string;
  /** Events sent to the URL. */
  events: string[];
  /** Status of the hook. */
  status: string;
  /**
   * Secret Sentry signs each request with (the `X-ServiceHook-Signature`
   * header is an HMAC-SHA256 of the body).
   */
  secret: Redacted.Redacted<string>;
  /** When the hook was created (ISO 8601). */
  dateCreated: string;
}

export type ServiceHook = Resource<
  "Sentry.ServiceHook",
  ServiceHookProps,
  ServiceHookAttributes,
  never,
  Providers
>;

/**
 * A Sentry service hook: a webhook that receives a project's events.
 * Service hooks need the `servicehooks` feature on the organization.
 * @see https://docs.sentry.io/api/projects/register-a-new-service-hook/
 *
 * ### Creating a Service Hook
 * **Example:** Send alerted events to a Worker and verify them
 * ```typescript
 * const hook = yield* Sentry.ServiceHook("Alerts", {
 *   organization: "acme",
 *   project: project.slug,
 *   url: "https://hooks.example.com/sentry",
 *   events: ["event.alert"],
 * });
 * yield* Cloudflare.Worker("Hooks", {
 *   main: "./src/hooks.ts",
 *   vars: { SENTRY_HOOK_SECRET: hook.secret },
 * });
 * ```
 *
 * @resource
 * @product Service Hooks
 */
export const ServiceHook = Resource<ServiceHook>("Sentry.ServiceHook");

type HookResponse = Sentry.GetAServiceHookResponse;

const toAttrs = (
  organization: string,
  project: string,
  hook: HookResponse,
): ServiceHookAttributes => ({
  id: hook.id,
  organization,
  project,
  url: hook.url,
  events: [...hook.events].sort(),
  status: hook.status,
  secret: Redacted.isRedacted(hook.secret) ? hook.secret : Redacted.make(hook.secret),
  dateCreated: hook.dateCreated,
});

const sameEvents = (desired: readonly string[], observed: readonly string[]) =>
  desired.length === observed.length &&
  [...desired].sort().every((e, i) => e === [...observed].sort()[i]);

export const ServiceHookProvider = () =>
  Provider.effect(
    ServiceHook,
    Effect.gen(function* () {
      const register = yield* Sentry.registerANewServiceHook;
      const get = yield* Sentry.getAServiceHook;
      const list = yield* Sentry.listAProjectSServiceHooks;
      const update = yield* Sentry.updateAServiceHook;
      const remove = yield* Sentry.removeAServiceHook;

      const getById = (organization: string, project: string, id: string) =>
        get({
          organization_id_or_slug: organization,
          project_id_or_slug: project,
          hook_id: id,
        }).pipe(Effect.catchTag("NotFound", () => Effect.undefined));

      // Hooks have no client-chosen identifier; without state, the URL is
      // the handle.
      const findByUrl = (organization: string, project: string, url: string) =>
        list({ organization_id_or_slug: organization, project_id_or_slug: project }).pipe(
          Effect.map((hooks) => hooks.find((hook) => hook.url === url)),
          Effect.flatMap((found) =>
            found ? getById(organization, project, found.id) : Effect.succeed(undefined),
          ),
          Effect.catchTag("NotFound", () => Effect.undefined),
        );

      return {
        stables: ["id", "organization", "project", "secret"],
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
        read: Effect.fn(function* ({ olds, output, previous }) {
          if (output) {
            const hook = yield* getById(output.organization, output.project, output.id);
            return hook ? toAttrs(output.organization, output.project, hook) : undefined;
          }
          if (!olds) return undefined;
          const hook = yield* findByUrl(olds.organization, olds.project, olds.url);
          if (!hook) return undefined;
          return unownedUnlessPrevious(
            toAttrs(olds.organization, olds.project, hook),
            previous,
            "id",
          );
        }),
        reconcile: Effect.fn(function* ({ news, output }) {
          const { organization, project, url, events } = news;
          const scope = { organization_id_or_slug: organization, project_id_or_slug: project };

          // Observe — the hook in state, if it still exists.
          let hook =
            output && output.organization === organization && output.project === project
              ? yield* getById(organization, project, output.id)
              : undefined;

          // Ensure — register it.
          if (!hook) {
            const created = yield* register({ ...scope, url, events });
            hook = yield* get({ ...scope, hook_id: created.id });
          }

          // Sync — URL and events.
          if (hook.url !== url || !sameEvents(events, hook.events)) {
            yield* update({ ...scope, hook_id: hook.id, url, events });
            hook = yield* get({ ...scope, hook_id: hook.id });
          }

          return toAttrs(organization, project, hook);
        }),
        delete: Effect.fn(function* ({ output }) {
          yield* remove({
            organization_id_or_slug: output.organization,
            project_id_or_slug: output.project,
            hook_id: output.id,
          }).pipe(Effect.catchTag("NotFound", () => Effect.void));
        }),
      };
    }),
  );
