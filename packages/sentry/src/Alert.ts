import * as Sentry from "@distilled.cloud/sentry";
import { unownedUnlessPrevious } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import type { Providers } from "./Providers.ts";

/**
 * Conditions on which the alert triggers, e.g.
 * `{ logicType: "any-short", conditions: [{ type: "first_seen_event",
 * comparison: true, conditionResult: true }] }`.
 */
export type AlertTriggers = Sentry.CreateOrganizationWorkflowRequestTriggers;

/**
 * Filters checked before actions fire, each with the actions to fire, e.g.
 * `{ logicType: "all", conditions: [{ type: "level", comparison: { level: 40,
 * match: "gte" }, conditionResult: true }], actions: [{ type: "email",
 * config: { targetType: "team", targetIdentifier: "4" }, data: {} }] }`.
 */
export type AlertActionFilter = Sentry.CreateOrganizationWorkflowRequestActionFiltersItem;

/** How often the alert may fire, in minutes. */
export type AlertFrequency = 0 | 5 | 10 | 30 | 60 | 180 | 720 | 1440;

export interface AlertProps {
  /**
   * Slug of the organization that owns the alert. Changing it triggers a
   * replacement.
   */
  organization: string;
  /**
   * Name of the alert.
   *
   * @default the resource's logical id
   */
  name?: string;
  /**
   * IDs of the monitors whose issues the alert acts on: a
   * {@link MetricMonitor}'s `id`, or the IDs of a project's built-in issue
   * monitors. Alchemy owns this link, so leave `workflowIds` off monitors.
   *
   * @default []
   */
  monitors?: (string | number)[];
  /** Conditions on which the alert triggers. */
  triggers?: AlertTriggers;
  /**
   * Filters checked before actions fire, each with its actions.
   *
   * @default []
   */
  actionFilters?: AlertActionFilter[];
  /**
   * How often the alert may fire for the same issue, in minutes.
   *
   * @default 30
   */
  frequency?: AlertFrequency;
  /**
   * Environment the alert evaluates in. `null` for all environments.
   *
   * @default null
   */
  environment?: string | null;
  /**
   * Whether the alert fires.
   *
   * @default true
   */
  enabled?: boolean;
  /** Owner of the alert, as `team:<id>` or `user:<id>`. */
  owner?: string | null;
}

export interface AlertAttributes {
  /** Alert ID. */
  id: string;
  /** Name of the alert. */
  name: string;
  /** Slug of the organization that owns the alert. */
  organization: string;
  /** Whether the alert fires. */
  enabled: boolean;
  /** IDs of the monitors the alert acts on. */
  monitors: string[];
  /** Environment the alert evaluates in, or `null` for all. */
  environment: string | null;
  /** Owner of the alert, or `null`. */
  owner: string | null;
  /** When the alert was created (ISO 8601). */
  dateCreated: string;
}

export type Alert = Resource<"Sentry.Alert", AlertProps, AlertAttributes, never, Providers>;

/**
 * A Sentry alert: when an issue from one of its monitors matches the
 * triggers and filters, run the actions (email, Slack, PagerDuty, a
 * webhook…).
 *
 * Alerts replace Sentry's issue alert rules.
 * @see https://docs.sentry.io/api/monitors/create-an-alert-for-an-organization/
 *
 * ### Creating an Alert
 * **Example:** Email a team when a metric monitor opens an issue
 * ```typescript
 * const alert = yield* Sentry.Alert("ErrorSpikeAlert", {
 *   organization: "acme",
 *   monitors: [errors.id],
 *   triggers: {
 *     logicType: "any-short",
 *     conditions: [{ type: "first_seen_event", comparison: true, conditionResult: true }],
 *   },
 *   actionFilters: [
 *     {
 *       logicType: "all",
 *       conditions: [
 *         { type: "issue_priority_greater_or_equal", comparison: 75, conditionResult: true },
 *       ],
 *       actions: [
 *         { type: "email", config: { targetType: "team", targetIdentifier: team.id }, data: {} },
 *       ],
 *     },
 *   ],
 *   frequency: 60,
 * });
 * ```
 *
 * @resource
 * @product Alerts
 */
export const Alert = Resource<Alert>("Sentry.Alert");

type WorkflowResponse = Sentry.GetOrganizationWorkflowResponse;

const toAttrs = (organization: string, workflow: WorkflowResponse): AlertAttributes => ({
  id: workflow.id,
  name: workflow.name,
  organization,
  enabled: workflow.enabled,
  monitors: (workflow.detectorIds ?? []).map(String).sort(),
  environment: workflow.environment,
  owner: workflow.owner,
  dateCreated: workflow.dateCreated,
});

export const AlertProvider = () =>
  Provider.effect(
    Alert,
    Effect.gen(function* () {
      const create = yield* Sentry.createOrganizationWorkflow;
      const get = yield* Sentry.getOrganizationWorkflow;
      const list = yield* Sentry.listOrganizationWorkflows;
      const update = yield* Sentry.updateOrganizationWorkflow;
      const del = yield* Sentry.deleteOrganizationWorkflow;

      const getById = (organization: string, id: string) =>
        get({ organization_id_or_slug: organization, workflow_id: Number(id) }).pipe(
          Effect.catchTag("NotFound", () => Effect.undefined),
        );

      // Alerts have no client-chosen identifier, so without state the only
      // handle is the name. Names aren't unique; take the first match.
      const findByName = (organization: string, name: string) =>
        list({ organization_id_or_slug: organization, query: name }).pipe(
          Effect.map((workflows) => workflows.find((workflow) => workflow.name === name)),
          Effect.catchTag("NotFound", () => Effect.undefined),
        );

      const body = (id: string, props: AlertProps) => ({
        name: props.name ?? id,
        enabled: props.enabled ?? true,
        detectorIds: (props.monitors ?? []).map(Number),
        config: { frequency: props.frequency ?? 30 },
        environment: props.environment ?? null,
        triggers: props.triggers ?? { logicType: "any-short", conditions: [] },
        actionFilters: props.actionFilters ?? [],
        ...(props.owner !== undefined ? { owner: props.owner } : {}),
      });

      return {
        stables: ["id", "organization"],
        diff: Effect.fn(function* ({ news, output }) {
          if (!isResolved(news)) return undefined;
          if (output && news.organization !== output.organization) {
            return { action: "replace" } as const;
          }
          return undefined;
        }),
        read: Effect.fn(function* ({ id, olds, output, previous }) {
          if (output) {
            const workflow = yield* getById(output.organization, output.id);
            return workflow ? toAttrs(output.organization, workflow) : undefined;
          }
          if (!olds) return undefined;
          const found = yield* findByName(olds.organization, olds.name ?? id);
          if (!found) return undefined;
          return unownedUnlessPrevious(
            toAttrs(olds.organization, found as WorkflowResponse),
            previous,
            "id",
          );
        }),
        reconcile: Effect.fn(function* ({ id, news, output }) {
          const organization = news.organization;
          const desired = body(id, news);

          // Observe — the alert in state, if it still exists.
          let workflow =
            output && output.organization === organization
              ? yield* getById(organization, output.id)
              : undefined;

          if (!workflow) {
            // Ensure — create it.
            workflow = yield* create({ organization_id_or_slug: organization, ...desired });
          } else {
            // Sync — the API adds ids to every condition and action on the
            // way back, so send the whole desired alert rather than diffing
            // nested structures. reconcile only runs when props changed.
            workflow = yield* update({
              organization_id_or_slug: organization,
              workflow_id: Number(workflow.id),
              ...desired,
            });
          }

          return toAttrs(organization, workflow);
        }),
        delete: Effect.fn(function* ({ output }) {
          yield* del({
            organization_id_or_slug: output.organization,
            workflow_id: Number(output.id),
          }).pipe(Effect.catchTag("NotFound", () => Effect.void));
        }),
      };
    }),
  );
