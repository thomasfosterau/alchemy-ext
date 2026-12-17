import * as Actions from "@distilled.cloud/posthog/actions";
import { unownedUnlessPrevious } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import { dropsNestedValue, findFirst, isSubset, nameOrPhysical, sameTags } from "./internal.ts";
import type { Providers } from "./Providers.ts";

/** How a step compares text, a link or a URL. */
export type ActionMatching = "contains" | "regex" | "exact";

/** A property filter on an action step. */
export type ActionProperty = Actions.ActionStepPropertyFilter;

/**
 * One way to match the action. An event matches the step when every field
 * set on it matches; the action matches when any step does.
 */
export interface ActionStep {
  /** Event name, e.g. `$pageview`, `$autocapture` or a custom event. */
  event?: string;
  /** Property filters, all of which must match. */
  properties?: ActionProperty[];
  /** CSS selector of the element (autocapture). */
  selector?: string;
  /** HTML tag name of the element (autocapture). */
  tagName?: string;
  /** Element text (autocapture). */
  text?: string;
  /** @default "exact" */
  textMatching?: ActionMatching;
  /** Link target of the element (autocapture). */
  href?: string;
  /** @default "exact" */
  hrefMatching?: ActionMatching;
  /** Page URL. */
  url?: string;
  /** @default "contains" */
  urlMatching?: ActionMatching;
}

export interface ActionProps {
  /**
   * ID of the project the action belongs to, e.g. `project.id`. Changing it
   * triggers a replacement.
   */
  project: number | string;
  /**
   * Action name, unique within the project. Changing it renames the action.
   *
   * @default ${stack}-${id}-${stage}-${suffix}
   */
  name?: string;
  /** What the action represents. */
  description?: string;
  /** Steps that define the action. Any step matching is enough. */
  steps: ActionStep[];
  /** Tags on the action. */
  tags?: string[];
  /** Post to the project's Slack webhook each time the action happens. */
  postToSlack?: boolean;
  /** Slack message template, e.g. `[user] did [event]`. */
  slackMessageFormat?: string;
}

export interface ActionAttributes {
  /** Action ID, used by insights, cohorts and experiment metrics. */
  id: number;
  /** ID of the project the action belongs to. */
  project: string;
  /** Action name. */
  name: string;
}

export type Action = Resource<
  "PostHog.Action",
  ActionProps,
  ActionAttributes,
  never,
  Providers,
  ActionLookup
>;

/** Props for {@link Action.lookup}: find an action by name. */
export interface ActionLookup {
  /** ID of the project the action belongs to. */
  project: number | string;
  /** Action name. */
  name: string;
}

/** PostHog returned an action without its id. */
export class ActionUnexpectedResponse extends Data.TaggedError("ActionUnexpectedResponse")<{
  readonly message: string;
}> {}

/**
 * A PostHog action: a named group of events (a page view of the pricing
 * page, a click on "Sign up") that insights, cohorts and experiments can
 * use as one event.
 *
 * Deleting the resource soft-deletes the action, as the PostHog UI does.
 * @see https://posthog.com/docs/data/actions
 *
 * ### Creating an Action
 * **Example:** Pricing page views
 * ```typescript
 * const viewedPricing = yield* PostHog.Action("ViewedPricing", {
 *   project: project.id,
 *   name: "Viewed pricing",
 *   steps: [{ event: "$pageview", url: "/pricing", urlMatching: "contains" }],
 * });
 * ```
 *
 * **Example:** Sign up, from either a button click or a server event
 * ```typescript
 * yield* PostHog.Action("SignedUp", {
 *   project: project.id,
 *   name: "Signed up",
 *   steps: [
 *     { event: "$autocapture", selector: "[data-attr='signup']" },
 *     { event: "user_signed_up" },
 *   ],
 * });
 * ```
 *
 * @resource
 * @product Product Analytics
 */
export const Action = Resource<Action>("PostHog.Action");

const toStep = (step: ActionStep): Actions.ActionStepJSONInput => ({
  event: step.event ?? null,
  properties: step.properties ?? [],
  selector: step.selector ?? null,
  tag_name: step.tagName ?? null,
  text: step.text ?? null,
  href: step.href ?? null,
  url: step.url ?? null,
  ...(step.text !== undefined ? { text_matching: step.textMatching ?? "exact" } : {}),
  ...(step.href !== undefined ? { href_matching: step.hrefMatching ?? "exact" } : {}),
  ...(step.url !== undefined ? { url_matching: step.urlMatching ?? "contains" } : {}),
});

/** A stored step in the shape {@link toStep} builds, so the two compare. */
const observedStep = (step: Actions.ActionStepJSON) => ({
  ...step,
  event: step.event ?? null,
  properties: step.properties ?? [],
  selector: step.selector ?? null,
  tag_name: step.tag_name ?? null,
  text: step.text ?? null,
  href: step.href ?? null,
  url: step.url ?? null,
});

const toAttrs = Effect.fn(function* (project: string, action: Actions.ActionOutput) {
  if (action.id === undefined) {
    return yield* new ActionUnexpectedResponse({
      message: `PostHog returned an action without an id in project ${project}`,
    });
  }
  return { id: action.id, project, name: action.name ?? "" } satisfies ActionAttributes;
});

export const ActionProvider = () =>
  Provider.effect(
    Action,
    Effect.gen(function* () {
      const create = yield* Actions.createAction;
      const get = yield* Actions.getAction;
      const list = yield* Actions.listActions;
      const patch = yield* Actions.updateActionsPartial;

      const getById = (project: string, id: number) =>
        get({ project_id: project, id }).pipe(
          Effect.map((action) => (action.deleted ? undefined : action)),
          Effect.catchTag("NotFound", () => Effect.undefined),
        );

      // Names are unique among live actions in a project.
      const findByName = (project: string, name: string) =>
        findFirst(
          (paging) => list({ project_id: project, search: name, ...paging }),
          (action) => action.name === name && !action.deleted,
        );

      const desiredBody = (name: string, props: ActionProps) => ({
        name,
        description: props.description ?? "",
        steps: props.steps.map(toStep),
        ...(props.tags !== undefined ? { tags: props.tags } : {}),
        ...(props.postToSlack !== undefined ? { post_to_slack: props.postToSlack } : {}),
        ...(props.slackMessageFormat !== undefined
          ? { slack_message_format: props.slackMessageFormat }
          : {}),
      });

      const inSync = (body: ReturnType<typeof desiredBody>, action: Actions.ActionOutput) => {
        const { tags, steps, ...rest } = body;
        return (
          isSubset(rest, action) &&
          isSubset(steps, (action.steps ?? []).map(observedStep)) &&
          sameTags(tags, action.tags)
        );
      };

      return {
        stables: ["id", "project"],
        diff: Effect.fn(function* ({ news, output }) {
          if (!isResolved(news)) return undefined;
          if (output && String(news.project) !== output.project) {
            return { action: "replace" } as const;
          }
          return undefined;
        }),
        read: Effect.fn(function* ({ id, instanceId, olds, output, previous }) {
          if (output) {
            const action = yield* getById(output.project, output.id);
            return action ? yield* toAttrs(output.project, action) : undefined;
          }
          if (!olds) return undefined;
          const project = String(olds.project);
          const action = yield* findByName(
            project,
            yield* nameOrPhysical(olds.name, id, instanceId),
          );
          if (!action) return undefined;
          return unownedUnlessPrevious(yield* toAttrs(project, action), previous, "id");
        }),
        reconcile: Effect.fn(function* ({ id, instanceId, news, olds, output }) {
          const project = String(news.project);
          const name = yield* nameOrPhysical(news.name, id, instanceId);
          const body = desiredBody(name, news);

          // Observe — by id in state, then by name (a lost state write).
          let action =
            (output && output.project === project
              ? yield* getById(project, output.id)
              : undefined) ?? (yield* findByName(project, name));

          // Ensure.
          if (!action)
            return yield* toAttrs(project, yield* create({ project_id: project, ...body }));

          // Sync — PATCH the whole desired body when anything differs, or
          // when a value inside it was removed since the last deploy.
          if (!inSync(body, action) || dropsNestedValue(olds && desiredBody(name, olds), body)) {
            const current = yield* toAttrs(project, action);
            action = yield* patch({ project_id: project, id: current.id, ...body });
          }
          return yield* toAttrs(project, action);
        }),
        delete: Effect.fn(function* ({ output }) {
          // PostHog forbids hard deletes of actions: soft-delete like the UI.
          yield* patch({ project_id: output.project, id: output.id, deleted: true }).pipe(
            Effect.catchTag("NotFound", () => Effect.void),
          );
        }),
        lookup: Effect.fn(function* ({ project, name }) {
          const action = yield* findByName(String(project), name);
          return action ? yield* toAttrs(String(project), action) : undefined;
        }),
      };
    }),
  );
