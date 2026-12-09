import * as Sentry from "@distilled.cloud/sentry";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import type { Providers } from "./Providers.ts";

/** Inbound filters a project can turn on. */
export type InboundFilterId =
  | "browser-extensions"
  | "localhost"
  | "filtered-transaction"
  | "web-crawlers"
  | "legacy-browsers"
  | (string & {});

export interface InboundFilterProps {
  /**
   * Slug of the organization that owns the project. Changing it triggers a
   * replacement.
   */
  organization: string;
  /** Slug of the project. Changing it triggers a replacement. */
  project: string;
  /** Which filter. Changing it triggers a replacement. */
  filter: InboundFilterId;
  /**
   * Whether the filter drops events. Ignored for `legacy-browsers`, which
   * is on when {@link browsers} is non-empty.
   *
   * @default true
   */
  active?: boolean;
  /**
   * For `legacy-browsers`: the browsers whose old versions are dropped,
   * e.g. `["ie", "safari", "edge"]`. Browsers left out are not filtered.
   */
  browsers?: string[];
}

export interface InboundFilterAttributes {
  /** `${project}:${filter}`. */
  id: string;
  /** Slug of the organization that owns the project. */
  organization: string;
  /** Slug of the project. */
  project: string;
  /** Which filter. */
  filter: string;
  /** Whether the filter drops events. */
  active: boolean;
  /** For `legacy-browsers`, the browsers filtered. */
  browsers: string[];
}

export type InboundFilter = Resource<
  "Sentry.InboundFilter",
  InboundFilterProps,
  InboundFilterAttributes,
  never,
  Providers
>;

/**
 * One of a project's inbound data filters: Sentry drops matching events
 * before they count towards quota. Every project has every filter, so this
 * resource turns one on (and off again when destroyed) rather than creating
 * anything.
 * @see https://docs.sentry.io/concepts/data-management/filtering/
 *
 * ### Turning on Filters
 * **Example:** Drop events from localhost and browser extensions
 * ```typescript
 * yield* Sentry.InboundFilter("NoLocalhost", {
 *   organization: "acme",
 *   project: project.slug,
 *   filter: "localhost",
 * });
 * yield* Sentry.InboundFilter("NoExtensions", {
 *   organization: "acme",
 *   project: project.slug,
 *   filter: "browser-extensions",
 * });
 * ```
 *
 * **Example:** Drop errors from old Internet Explorer and Safari
 * ```typescript
 * yield* Sentry.InboundFilter("LegacyBrowsers", {
 *   organization: "acme",
 *   project: project.slug,
 *   filter: "legacy-browsers",
 *   browsers: ["ie", "safari"],
 * });
 * ```
 *
 * @resource
 * @product Inbound Filters
 */
export const InboundFilter = Resource<InboundFilter>("Sentry.InboundFilter");

const LEGACY = "legacy-browsers";

const isLegacy = (filter: string) => filter === LEGACY || filter === "legacy-browser";

export const InboundFilterProvider = () =>
  Provider.effect(
    InboundFilter,
    Effect.gen(function* () {
      const list = yield* Sentry.listProjectFilters;
      const update = yield* Sentry.updateProjectFilter;

      const observe = (organization: string, project: string, filter: string) =>
        list({ organization_id_or_slug: organization, project_id_or_slug: project }).pipe(
          Effect.map((filters) => filters.find((f) => f.id === filter)),
          Effect.map((found): InboundFilterAttributes | undefined =>
            found
              ? {
                  id: `${project}:${filter}`,
                  organization,
                  project,
                  filter,
                  active: Array.isArray(found.active) ? found.active.length > 0 : found.active,
                  browsers: Array.isArray(found.active) ? [...found.active].sort() : [],
                }
              : undefined,
          ),
        );

      const apply = (props: InboundFilterProps, active: boolean, browsers: string[]) =>
        update({
          organization_id_or_slug: props.organization,
          project_id_or_slug: props.project,
          filter_id: props.filter,
          ...(isLegacy(props.filter) ? { subfilters: browsers } : { active }),
        });

      return {
        stables: ["id", "organization", "project", "filter"],
        diff: Effect.fn(function* ({ news, output }) {
          if (!isResolved(news)) return undefined;
          if (
            output &&
            (news.organization !== output.organization ||
              news.project !== output.project ||
              news.filter !== output.filter)
          ) {
            return { action: "replace" } as const;
          }
          return undefined;
        }),
        // A project setting, not an object: it always exists, so there is
        // no ownership to check.
        read: Effect.fn(function* ({ olds, output }) {
          const props = output ?? olds;
          if (!props) return undefined;
          return yield* observe(props.organization, props.project, props.filter);
        }),
        reconcile: Effect.fn(function* ({ news }) {
          const active = news.active ?? true;
          const browsers = [...(news.browsers ?? [])].sort();
          const observed = yield* observe(news.organization, news.project, news.filter);
          const inSync = isLegacy(news.filter)
            ? observed !== undefined &&
              observed.browsers.length === browsers.length &&
              observed.browsers.every((b, i) => b === browsers[i])
            : observed?.active === active;
          if (!inSync) yield* apply(news, active, browsers);
          return (
            (yield* observe(news.organization, news.project, news.filter)) ?? {
              id: `${news.project}:${news.filter}`,
              organization: news.organization,
              project: news.project,
              filter: news.filter,
              active: isLegacy(news.filter) ? browsers.length > 0 : active,
              browsers: isLegacy(news.filter) ? browsers : [],
            }
          );
        }),
        // Turn the filter back off.
        delete: Effect.fn(function* ({ output }) {
          yield* apply(output, false, []).pipe(Effect.catchTag("NotFound", () => Effect.void));
        }),
      };
    }),
  );
