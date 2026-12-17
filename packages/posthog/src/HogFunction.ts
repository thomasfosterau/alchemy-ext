import * as Hog from "@distilled.cloud/posthog/hog_functions";
import { unownedUnlessPrevious } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import {
  findOnly,
  dropsNestedValue,
  isSubset,
  makeDigestValues,
  matchesWithSecrets,
  nameOrPhysical,
  revealValues,
  type ValueDigests,
} from "./internal.ts";
import type { Providers } from "./Providers.ts";

/** What kind of function it is. */
export type HogFunctionType = Hog.HogFunctionTypeEnum;

/** Which events, actions or properties trigger the function. */
export type HogFunctionFilters = Hog.HogFunctionFilters;

/** Declares one of the inputs a function's code reads. */
export type HogFunctionInputSchema = Hog.InputsSchemaItem;

export interface HogFunctionProps {
  /**
   * ID of the project the function belongs to, e.g. `project.id`. Changing
   * it triggers a replacement.
   */
  project: number | string;
  /**
   * Function name.
   *
   * @default ${stack}-${id}-${stage}-${suffix}
   */
  name?: string;
  /** What the function does. */
  description?: string;
  /**
   * The kind of function. Changing it triggers a replacement.
   *
   * - `destination`: send events to another service (Slack, a webhook, a CRM).
   * - `transformation`: change or drop events before they are stored.
   * - `site_app` / `site_destination`: run in the browser with posthog-js.
   * - `source_webhook`: turn incoming HTTP requests into events.
   * - `internal_destination`: react to PostHog's own events (alerts, issues).
   *
   * @default "destination"
   */
  type?: HogFunctionType;
  /**
   * Template to start from, e.g. `template-slack` or `template-webhook`.
   * PostHog fills in {@link hog} and {@link inputsSchema} from it when they
   * are left out. Changing it triggers a replacement.
   */
  templateId?: string;
  /** Hog source code. Required without a {@link templateId}. */
  hog?: string;
  /** Inputs the code reads. Required without a {@link templateId}. */
  inputsSchema?: HogFunctionInputSchema[];
  /**
   * Input values by key, e.g. `{ url: "https://...", token: Redacted.make(token) }`.
   * Strings may use `{event.properties.x}` templating.
   *
   * Pass secret inputs (API tokens, webhook secrets) as `Redacted`: props
   * are kept in Alchemy state, and only `Redacted` values are encrypted
   * there when the state store has `StateEncryption`. The provider reveals
   * them only to build the request. PostHog hides secret inputs after
   * saving, so the provider re-sends one only when its value here changes,
   * which it tells from {@link HogFunctionAttributes.inputDigests}.
   */
  inputs?: Record<string, unknown>;
  /** Which events trigger the function. */
  filters?: HogFunctionFilters;
  /** Run at most once per hash (e.g. per person) within a time window. */
  masking?: Hog.HogFunctionMasking;
  /** Per-event-type mappings, for destinations that support them. */
  mappings?: Hog.MappingsInput[];
  /**
   * Whether the function runs.
   *
   * @default true
   */
  enabled?: boolean;
  /** Position among the project's transformations, which run in order. */
  executionOrder?: number;
}

export interface HogFunctionAttributes {
  /** Function ID (a UUID). */
  id: string;
  /** ID of the project the function belongs to. */
  project: string;
  /** Function name. */
  name: string;
  /** The kind of function. */
  type: string;
  /** Whether the function runs. */
  enabled: boolean;
  /**
   * HMAC-SHA256 of each input value last sent, keyed by the PostHog API
   * key, so a hidden secret's change shows without keeping it in state.
   */
  inputDigests: ValueDigests | undefined;
}

export type HogFunction = Resource<
  "PostHog.HogFunction",
  HogFunctionProps,
  HogFunctionAttributes,
  never,
  Providers,
  HogFunctionLookup
>;

/** Props for {@link HogFunction.lookup}: find a function by id. */
export interface HogFunctionLookup {
  /** ID of the project the function belongs to. */
  project: number | string;
  /** Function ID. */
  id: string;
}

/** PostHog returned a function without its id. */
export class HogFunctionUnexpectedResponse extends Data.TaggedError(
  "HogFunctionUnexpectedResponse",
)<{ readonly message: string }> {}

/**
 * A PostHog CDP function written in Hog: a destination that sends events to
 * another service, a transformation that rewrites events on ingestion, a
 * site app, or a webhook source.
 *
 * Deleting the resource soft-deletes the function, as the PostHog UI does.
 * @see https://posthog.com/docs/cdp
 *
 * ### Destinations
 * **Example:** Post sign-ups to Slack
 * ```typescript
 * yield* PostHog.HogFunction("SignupsToSlack", {
 *   project: project.id,
 *   name: "Sign-ups to Slack",
 *   templateId: "template-slack",
 *   inputs: {
 *     slack_workspace: 123, // ID of the project's Slack integration
 *     channel: "C0123456789",
 *     text: "*{person.name}* signed up",
 *   },
 *   filters: { events: [{ id: "user_signed_up", type: "events" }] },
 * });
 * ```
 *
 * **Example:** A webhook with your own code
 * ```typescript
 * yield* PostHog.HogFunction("Webhook", {
 *   project: project.id,
 *   hog: "fetch(inputs.url, { method: 'POST', body: event })",
 *   inputsSchema: [{ key: "url", type: "string", label: "URL", required: true }],
 *   inputs: { url: "https://example.com/hook" },
 *   filters: { events: [{ id: "$pageview", type: "events" }] },
 * });
 * ```
 *
 * ### Transformations
 * **Example:** Drop events from internal IPs
 * ```typescript
 * yield* PostHog.HogFunction("DropInternal", {
 *   project: project.id,
 *   type: "transformation",
 *   hog: "if (event.properties.$ip == '10.0.0.1') { return null }\nreturn event",
 * });
 * ```
 *
 * @resource
 * @product Data Pipelines
 */
export const HogFunction = Resource<HogFunction>("PostHog.HogFunction");

const toAttrs = Effect.fn(function* (
  project: string,
  fn: Hog.HogFunctionOutput,
  inputDigests: ValueDigests | undefined,
) {
  if (fn.id === undefined) {
    return yield* new HogFunctionUnexpectedResponse({
      message: `PostHog returned a hog function without an id in project ${project}`,
    });
  }
  return {
    id: fn.id,
    project,
    name: fn.name ?? "",
    type: fn.type ?? "destination",
    enabled: fn.enabled ?? false,
    inputDigests,
  } satisfies HogFunctionAttributes;
});

/** Inputs as PostHog takes them, `Redacted` values revealed. */
const toInputs = (inputs: Record<string, unknown> | undefined) => {
  const revealed = revealValues(inputs);
  return revealed === undefined
    ? undefined
    : Object.fromEntries(Object.entries(revealed).map(([key, value]) => [key, { value }]));
};

export const HogFunctionProvider = () =>
  Provider.effect(
    HogFunction,
    Effect.gen(function* () {
      const create = yield* Hog.createHogFunction;
      const get = yield* Hog.getHogFunction;
      const list = yield* Hog.listHogFunctions;
      const patch = yield* Hog.updateHogFunctionsPartial;
      const digestValues = yield* makeDigestValues;

      // A deleted function reads as NotFound.
      const getById = (project: string, id: string) =>
        get({ project_id: project, id }).pipe(Effect.catchTag("NotFound", () => Effect.undefined));

      // Names are not unique: only an unambiguous match is adopted.
      const findByName = (project: string, type: string, name: string) =>
        findOnly(
          (paging) => list({ project_id: project, type: [type], ...paging }),
          (fn) => fn.name === name,
        ).pipe(
          Effect.flatMap((match) =>
            match?.id === undefined ? Effect.undefined : getById(project, match.id),
          ),
        );

      /** Fields compared as a subset of what PostHog stores. */
      const desiredBody = (name: string, props: HogFunctionProps) => ({
        name,
        description: props.description ?? "",
        enabled: props.enabled ?? true,
        ...(props.hog !== undefined ? { hog: props.hog } : {}),
        ...(props.inputsSchema !== undefined ? { inputs_schema: props.inputsSchema } : {}),
        ...(props.filters !== undefined ? { filters: props.filters } : {}),
        ...(props.masking !== undefined ? { masking: props.masking } : {}),
        ...(props.mappings !== undefined ? { mappings: props.mappings } : {}),
        ...(props.executionOrder !== undefined ? { execution_order: props.executionOrder } : {}),
      });

      return {
        stables: ["id", "project", "type"],
        diff: Effect.fn(function* ({ news, olds, output }) {
          if (!isResolved(news) || !output) return undefined;
          if (
            String(news.project) !== output.project ||
            (news.type ?? "destination") !== output.type ||
            news.templateId !== olds?.templateId
          ) {
            return { action: "replace" } as const;
          }
          return undefined;
        }),
        read: Effect.fn(function* ({ id, instanceId, olds, output, previous }) {
          if (output) {
            const fn = yield* getById(output.project, output.id);
            return fn ? yield* toAttrs(output.project, fn, output.inputDigests) : undefined;
          }
          if (!olds) return undefined;
          const project = String(olds.project);
          const match = yield* findByName(
            project,
            olds.type ?? "destination",
            yield* nameOrPhysical(olds.name, id, instanceId),
          );
          if (!match) return undefined;
          // Adopted: nothing records what its hidden inputs hold.
          return unownedUnlessPrevious(yield* toAttrs(project, match, undefined), previous, "id");
        }),
        reconcile: Effect.fn(function* ({ id, instanceId, news, olds, output }) {
          const project = String(news.project);
          const type = news.type ?? "destination";
          const body = desiredBody(yield* nameOrPhysical(news.name, id, instanceId), news);
          const inputs = toInputs(news.inputs);
          const inputDigests = yield* digestValues("HogFunction.inputs", inputs);

          // Observe — by id in state, then by name (a lost state write).
          let fn =
            (output && output.project === project
              ? yield* getById(project, output.id)
              : undefined) ?? (yield* findByName(project, type, body.name));

          // Ensure.
          if (!fn) {
            return yield* toAttrs(
              project,
              yield* create({
                project_id: project,
                type,
                ...(news.templateId !== undefined ? { template_id: news.templateId } : {}),
                ...body,
                ...(inputs !== undefined ? { inputs } : {}),
              }),
              inputDigests,
            );
          }

          // Sync — PATCH when a field or a (possibly hidden) input differs.
          const inputsInSync = matchesWithSecrets(
            inputs,
            fn.inputs,
            inputDigests,
            output?.inputDigests,
          );
          if (
            !isSubset(body, fn) ||
            dropsNestedValue(olds && desiredBody(body.name, olds), body) ||
            !inputsInSync
          ) {
            const current = yield* toAttrs(project, fn, inputDigests);
            fn = yield* patch({
              project_id: project,
              id: current.id,
              ...body,
              ...(inputs !== undefined ? { inputs } : {}),
            });
          }
          return yield* toAttrs(project, fn, inputDigests);
        }),
        delete: Effect.fn(function* ({ output }) {
          // PostHog forbids hard deletes of functions: soft-delete like the UI.
          yield* patch({ project_id: output.project, id: output.id, deleted: true }).pipe(
            Effect.catchTag("NotFound", () => Effect.void),
          );
        }),
        lookup: Effect.fn(function* ({ project, id }) {
          const fn = yield* getById(String(project), id);
          return fn ? yield* toAttrs(String(project), fn, undefined) : undefined;
        }),
      };
    }),
  );
