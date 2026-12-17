import type { FeatureFlagFiltersSchema } from "@distilled.cloud/posthog/feature_flags";
import * as Surveys from "@distilled.cloud/posthog/surveys";
import { unownedUnlessPrevious } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import { dropsValue, isSubset } from "./internal.ts";
import type { Providers } from "./Providers.ts";

/** A survey question, as PostHog's API takes it. */
export type SurveyQuestion = Surveys.SurveyQuestionInputSchema;

/** Where the survey shows, e.g. URL and selector matching and wait periods. */
export type SurveyConditions = Surveys.SurveyConditionsSchema;

/** Colours, position and text of a popover survey. */
export type SurveyAppearance = Surveys.SurveyAppearanceSchema;

export interface SurveyProps {
  /**
   * ID of the project the survey belongs to, e.g. `project.id`. Changing it
   * triggers a replacement.
   */
  project: number | string;
  /**
   * Survey name, unique within the project.
   *
   * @default ${stack}-${id}-${stage}-${suffix}
   */
  name?: string;
  /** Internal description. Visitors never see it. */
  description?: string;
  /**
   * How the survey is shown.
   *
   * - `popover`: posthog-js shows it in a popover.
   * - `widget`: a feedback button opens it.
   * - `external_survey`: a hosted page PostHog serves.
   * - `api`: your own UI renders it and sends the responses.
   *
   * Changing it triggers a replacement, because PostHog keeps responses per
   * survey.
   *
   * @default "popover"
   */
  type?: Surveys.SurveyTypeEnum;
  /** The questions, in order. */
  questions?: SurveyQuestion[];
  /** Display conditions: URL, CSS selector, wait period, and so on. */
  conditions?: SurveyConditions;
  /** Appearance of a popover or widget survey. */
  appearance?: SurveyAppearance;
  /** Show the survey only to users who have this feature flag on, e.g. `flag.id`. */
  linkedFlag?: number;
  /** Show the survey only to users who match these release conditions. */
  targeting?: FeatureFlagFiltersSchema;
  /** Stop the survey after this many responses. */
  responsesLimit?: number;
  /** Archive the survey, hiding it from the survey list. */
  archived?: boolean;
}

export interface SurveyAttributes {
  /** Survey ID (a UUID). */
  id: string;
  /** ID of the project the survey belongs to. */
  project: string;
  /** Survey name. */
  name: string;
  /** How the survey is shown. */
  type: string;
  /** When the survey was launched (ISO 8601), or `undefined` for a draft. */
  startDate: string | undefined;
  /** When the survey was stopped (ISO 8601), or `undefined` while it runs. */
  endDate: string | undefined;
  /** Whether the survey is archived. */
  archived: boolean;
  /** When the survey was created (ISO 8601). */
  createdAt: string | undefined;
}

export type Survey = Resource<
  "PostHog.Survey",
  SurveyProps,
  SurveyAttributes,
  never,
  Providers,
  SurveyLookup
>;

/** Props for {@link Survey.lookup}: find a survey by id or by name. */
export type SurveyLookup =
  | { project: number | string; id: string }
  | { project: number | string; name: string };

/** PostHog returned a survey without its id. */
export class SurveyUnexpectedResponse extends Data.TaggedError("SurveyUnexpectedResponse")<{
  readonly message: string;
}> {}

/**
 * A PostHog survey: questions shown to users in a popover, a feedback
 * widget, a hosted page, or your own UI.
 *
 * The resource creates surveys as drafts and keeps their content in sync.
 * Launching and stopping a survey is left to the PostHog UI, so a deploy
 * never starts collecting responses by surprise. Deleting the resource
 * deletes the survey and its responses; use `RemovalPolicy.retain()` to
 * keep them.
 * @see https://posthog.com/docs/api/surveys
 *
 * ### Creating a Survey
 * **Example:** One-question popover survey
 * ```typescript
 * yield* PostHog.Survey("Nps", {
 *   project: project.id,
 *   name: "NPS",
 *   questions: [
 *     {
 *       type: "rating",
 *       question: "How likely are you to recommend us to a friend?",
 *       scale: 10,
 *       display: "number",
 *     },
 *   ],
 *   conditions: { url: "/dashboard", urlMatchType: "icontains" },
 * });
 * ```
 *
 * **Example:** API survey behind a feature flag
 * ```typescript
 * const flag = yield* PostHog.FeatureFlag("FeedbackFlag", {
 *   project: project.id,
 *   key: "feedback-survey",
 * });
 * yield* PostHog.Survey("Feedback", {
 *   project: project.id,
 *   name: "Feedback",
 *   type: "api",
 *   linkedFlag: flag.id,
 *   questions: [{ type: "open", question: "What should we build next?" }],
 * });
 * ```
 *
 * @resource
 * @product Survey
 */
export const Survey = Resource<Survey>("PostHog.Survey");

type SurveyRecord = Surveys.Survey | Surveys.SurveySerializerCreateUpdateOnlyOutput;

const toAttrs = Effect.fn(function* (project: string, survey: SurveyRecord) {
  if (survey.id === undefined) {
    return yield* new SurveyUnexpectedResponse({
      message: `PostHog returned a survey without an id in project ${project}`,
    });
  }
  return {
    id: survey.id,
    project,
    name: survey.name ?? "",
    type: survey.type ?? "popover",
    startDate: survey.start_date ?? undefined,
    endDate: survey.end_date ?? undefined,
    archived: survey.archived ?? false,
    createdAt: survey.created_at,
  } satisfies SurveyAttributes;
});

/** The managed fields, in the API's shape. Unset props are left alone. */
const desiredBody = (name: string, props: SurveyProps) => ({
  name,
  ...(props.description !== undefined ? { description: props.description } : {}),
  ...(props.questions !== undefined ? { questions: props.questions } : {}),
  ...(props.conditions !== undefined ? { conditions: props.conditions } : {}),
  ...(props.appearance !== undefined ? { appearance: props.appearance } : {}),
  ...(props.linkedFlag !== undefined ? { linked_flag_id: props.linkedFlag } : {}),
  ...(props.targeting !== undefined ? { targeting_flag_filters: props.targeting } : {}),
  ...(props.responsesLimit !== undefined ? { responses_limit: props.responsesLimit } : {}),
  ...(props.archived !== undefined ? { archived: props.archived } : {}),
});

/** What PostHog returns for each field of {@link desiredBody}. */
const observedFields = (survey: SurveyRecord): Record<string, unknown> => ({
  name: survey.name,
  description: survey.description ?? "",
  questions: survey.questions,
  conditions: survey.conditions,
  appearance: survey.appearance,
  linked_flag_id: "linked_flag_id" in survey ? survey.linked_flag_id : undefined,
  // PostHog stores targeting on a generated flag; it returns the filters there.
  targeting_flag_filters:
    "targeting_flag" in survey
      ? (survey.targeting_flag as { filters?: unknown } | undefined)?.filters
      : undefined,
  responses_limit: survey.responses_limit,
  archived: survey.archived ?? false,
});

export const SurveyProvider = () =>
  Provider.effect(
    Survey,
    Effect.gen(function* () {
      const create = yield* Surveys.createSurvey;
      const get = yield* Surveys.getSurvey;
      const list = yield* Surveys.listSurveys;
      const patch = yield* Surveys.updateSurveysPartial;
      const destroy = yield* Surveys.surveysDestroy;

      const getById = (project: string, id: string) =>
        get({ project_id: project, id }).pipe(Effect.catchTag("NotFound", () => Effect.undefined));

      // Names are unique per project. Archived surveys hold their names too.
      const findByName = Effect.fn(function* (project: string, name: string) {
        for (const archived of [false, true]) {
          const page = yield* list({ project_id: project, search: name, archived, limit: 100 });
          const match = page.results?.find((survey) => survey.name === name);
          if (match) return match;
        }
        return undefined;
      });

      const desiredName = (id: string, instanceId: string, props: SurveyProps | undefined) =>
        props?.name ? Effect.succeed(props.name) : createPhysicalName({ id, instanceId });

      return {
        stables: ["id", "project", "type"],
        diff: Effect.fn(function* ({ news, output }) {
          if (!isResolved(news)) return undefined;
          if (
            output &&
            (String(news.project) !== output.project || (news.type ?? "popover") !== output.type)
          ) {
            return { action: "replace" } as const;
          }
          return undefined;
        }),
        read: Effect.fn(function* ({ id, instanceId, olds, output, previous }) {
          if (output) {
            const survey = yield* getById(output.project, output.id);
            return survey ? yield* toAttrs(output.project, survey) : undefined;
          }
          if (!olds) return undefined;
          const project = String(olds.project);
          const match = yield* findByName(project, yield* desiredName(id, instanceId, olds));
          if (!match) return undefined;
          return unownedUnlessPrevious(yield* toAttrs(project, match), previous, "id");
        }),
        reconcile: Effect.fn(function* ({ id, instanceId, news, olds, output }) {
          const project = String(news.project);
          const name = yield* desiredName(id, instanceId, news);
          const body = desiredBody(name, news);

          // Observe — by id in state, then by name (a lost state write).
          let survey: SurveyRecord | undefined =
            (output && output.project === project
              ? yield* getById(project, output.id)
              : undefined) ?? (yield* findByName(project, name));

          // Ensure — a new survey starts as a draft (no `start_date`).
          if (!survey) {
            survey = yield* create({
              project_id: project,
              type: news.type ?? "popover",
              ...body,
            });
          }

          // Sync — PATCH the fields that differ. PostHog adds defaults (question
          // ids, appearance colours), so compare what we set as a subset, and
          // against the last deploy's body for values removed inside a field.
          const observed = observedFields(survey);
          const previous: Record<string, unknown> = olds ? desiredBody(name, olds) : {};
          const delta = Object.fromEntries(
            Object.entries(body).filter(
              ([key, value]) => !isSubset(value, observed[key]) || dropsValue(previous[key], value),
            ),
          );
          if (Object.keys(delta).length > 0) {
            const current = yield* toAttrs(project, survey);
            survey = yield* patch({ project_id: project, id: current.id, ...delta });
          }

          return yield* toAttrs(project, survey);
        }),
        delete: Effect.fn(function* ({ output }) {
          yield* destroy({ project_id: output.project, id: output.id }).pipe(
            Effect.catchTag("NotFound", () => Effect.void),
          );
        }),
        lookup: Effect.fn(function* (props) {
          const project = String(props.project);
          const survey =
            "id" in props
              ? yield* getById(project, props.id)
              : yield* findByName(project, props.name);
          return survey ? yield* toAttrs(project, survey) : undefined;
        }),
      };
    }),
  );
