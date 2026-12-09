import * as Proxy from "@distilled.cloud/posthog/reverse_proxy";
import { unownedUnlessPrevious } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import type { Providers } from "./Providers.ts";

export interface ReverseProxyProps {
  /**
   * ID of the organization that owns the proxy. Changing it triggers a
   * replacement.
   *
   * @default "@current", the API key's current organization
   */
  organization?: string;
  /**
   * Subdomain of your site that proxies to PostHog, e.g. `e.example.com`.
   * Changing it triggers a replacement.
   */
  domain: string;
  /** Where a visit to the proxy's root path redirects, e.g. your homepage. */
  rootRedirectUrl?: string;
}

export interface ReverseProxyAttributes {
  /** Proxy record ID (a UUID). */
  id: string;
  /** ID of the organization that owns the proxy, as given in props. */
  organization: string;
  /** The proxy's domain. */
  domain: string;
  /** Hostname to point the domain's CNAME record at. */
  targetCname: string;
  /**
   * Provisioning status: `waiting` for the CNAME, `issuing` a certificate,
   * then `valid`. `warning`, `erroring` and `timed_out` need attention.
   */
  status: string | undefined;
}

export type ReverseProxy = Resource<
  "PostHog.ReverseProxy",
  ReverseProxyProps,
  ReverseProxyAttributes,
  never,
  Providers,
  ReverseProxyLookup
>;

/** Props for {@link ReverseProxy.lookup}: find a proxy by domain. */
export interface ReverseProxyLookup {
  /** @default "@current" */
  organization?: string;
  /** The proxy's domain. */
  domain: string;
}

/** PostHog returned a proxy record without a field the provider needs. */
export class ReverseProxyUnexpectedResponse extends Data.TaggedError(
  "ReverseProxyUnexpectedResponse",
)<{ readonly message: string }> {}

/**
 * A PostHog managed reverse proxy: serves PostHog's ingestion and
 * posthog-js from a subdomain of your site, so ad blockers don't drop
 * events. Point a CNAME at `targetCname`; PostHog then issues a
 * certificate and the status turns `valid`.
 *
 * Deleting the resource deletes the proxy; PostHog finishes tearing it down
 * in the background.
 * @see https://posthog.com/docs/advanced/proxy/managed-reverse-proxy
 *
 * ### Creating a Reverse Proxy
 * **Example:** Proxy on a Cloudflare-managed subdomain
 * ```typescript
 * const proxy = yield* PostHog.ReverseProxy("Proxy", { domain: "e.example.com" });
 * yield* Cloudflare.DnsRecord("ProxyCname", {
 *   zone: zone.id,
 *   name: proxy.domain,
 *   type: "CNAME",
 *   content: proxy.targetCname,
 *   proxied: false,
 * });
 * // then posthog.init(key, { api_host: "https://e.example.com" })
 * ```
 *
 * @resource
 * @product Reverse Proxy
 */
export const ReverseProxy = Resource<ReverseProxy>("PostHog.ReverseProxy");

const CURRENT_ORGANIZATION = "@current";

const toAttrs = Effect.fn(function* (organization: string, record: Proxy.ProxyRecord) {
  if (record.id === undefined || !record.domain || !record.target_cname) {
    return yield* new ReverseProxyUnexpectedResponse({
      message: `PostHog returned a proxy record without an id, domain or target_cname`,
    });
  }
  return {
    id: record.id,
    organization,
    domain: record.domain,
    targetCname: record.target_cname,
    status: record.status,
  } satisfies ReverseProxyAttributes;
});

export const ReverseProxyProvider = () =>
  Provider.effect(
    ReverseProxy,
    Effect.gen(function* () {
      const create = yield* Proxy.createProxyRecord;
      const get = yield* Proxy.getProxyRecord;
      const list = yield* Proxy.listProxyRecords;
      const patch = yield* Proxy.updateProxyRecordsPartial;
      const del = yield* Proxy.proxyRecordsDestroy;

      // A record being torn down is gone as far as the stack cares.
      const live = (record: Proxy.ProxyRecord | undefined) =>
        record && record.status !== "deleting" ? record : undefined;

      const getById = (organization: string, id: string) =>
        get({ organization_id: organization, id }).pipe(
          Effect.map(live),
          Effect.catchTag("NotFound", () => Effect.undefined),
        );

      // Domains are unique, case-insensitively.
      const findByDomain = (organization: string, domain: string) =>
        list({ organization_id: organization }).pipe(
          Effect.map((page) =>
            live(
              page.results?.find((record) => record.domain?.toLowerCase() === domain.toLowerCase()),
            ),
          ),
        );

      return {
        stables: ["id", "organization", "domain", "targetCname"],
        diff: Effect.fn(function* ({ news, output }) {
          if (!isResolved(news) || !output) return undefined;
          if (
            (news.organization ?? CURRENT_ORGANIZATION) !== output.organization ||
            news.domain.toLowerCase() !== output.domain.toLowerCase()
          ) {
            return { action: "replace" } as const;
          }
          return undefined;
        }),
        read: Effect.fn(function* ({ olds, output, previous }) {
          if (output) {
            const record = yield* getById(output.organization, output.id);
            return record ? yield* toAttrs(output.organization, record) : undefined;
          }
          if (!olds) return undefined;
          const organization = olds.organization ?? CURRENT_ORGANIZATION;
          const record = yield* findByDomain(organization, olds.domain);
          if (!record) return undefined;
          return unownedUnlessPrevious(yield* toAttrs(organization, record), previous, "id");
        }),
        reconcile: Effect.fn(function* ({ news, output }) {
          const organization = news.organization ?? CURRENT_ORGANIZATION;

          // Observe — by id in state, then by domain (a lost state write).
          let record =
            (output && output.organization === organization
              ? yield* getById(organization, output.id)
              : undefined) ?? (yield* findByDomain(organization, news.domain));

          // Ensure.
          if (!record) {
            record = yield* create({ organization_id: organization, domain: news.domain });
          }

          // Sync — only the root redirect can change in place.
          if (
            news.rootRedirectUrl !== undefined &&
            record.root_redirect_url !== news.rootRedirectUrl
          ) {
            const current = yield* toAttrs(organization, record);
            record = yield* patch({
              organization_id: organization,
              id: current.id,
              root_redirect_url: news.rootRedirectUrl,
            });
          }
          return yield* toAttrs(organization, record);
        }),
        delete: Effect.fn(function* ({ output }) {
          yield* del({ organization_id: output.organization, id: output.id }).pipe(
            Effect.catchTag("NotFound", () => Effect.void),
          );
        }),
        lookup: Effect.fn(function* ({ organization = CURRENT_ORGANIZATION, domain }) {
          const record = yield* findByDomain(organization, domain);
          return record ? yield* toAttrs(organization, record) : undefined;
        }),
      };
    }),
  );
