import * as Annotations from "@distilled.cloud/posthog/annotations";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import type { Providers } from "./Providers.ts";

export interface AnnotationProps {
  /**
   * ID of the project the annotation belongs to, e.g. `project.id`.
   * Changing it triggers a replacement.
   */
  project: number | string;
  /** Text of the annotation, e.g. `Deployed v1.4.0`. */
  content: string;
  /** When the annotated event happened (ISO 8601), e.g. a deploy time. */
  date: string;
  /**
   * Where the annotation shows.
   *
   * - `project`: every chart in the project.
   * - `organization`: every chart in every project of the organization.
   * - `dashboard`: charts on {@link dashboard}.
   * - `dashboard_item`: only {@link insight}.
   *
   * @default "project"
   */
  scope?: "project" | "organization" | "dashboard" | "dashboard_item";
  /** ID of the dashboard, for `scope: "dashboard"`. */
  dashboard?: number;
  /** ID of the insight, for `scope: "dashboard_item"`. */
  insight?: number;
  /** Emoji shown on the chart marker. */
  emoji?: string;
}

export interface AnnotationAttributes {
  /** Annotation ID. */
  id: number;
  /** ID of the project the annotation belongs to. */
  project: string;
  /** Text of the annotation. */
  content: string;
  /** When the annotated event happened (ISO 8601). */
  date: string | undefined;
}

export type Annotation = Resource<
  "PostHog.Annotation",
  AnnotationProps,
  AnnotationAttributes,
  never,
  Providers
>;

/** PostHog returned an annotation without its id. */
export class AnnotationUnexpectedResponse extends Data.TaggedError("AnnotationUnexpectedResponse")<{
  readonly message: string;
}> {}

/**
 * A PostHog annotation: a marker on charts at a point in time, such as a
 * release or an incident.
 *
 * Annotations have no name, so the provider tracks one by id only.
 * Deleting the resource soft-deletes the annotation, as the PostHog UI does.
 * @see https://posthog.com/docs/data/annotations
 *
 * ### Creating an Annotation
 * **Example:** Mark a release on every chart
 * ```typescript
 * yield* PostHog.Annotation("Release", {
 *   project: project.id,
 *   content: "Released v2.0",
 *   date: "2026-12-01T09:00:00Z",
 *   emoji: "🚀",
 * });
 * ```
 *
 * @resource
 * @product Product Analytics
 */
export const Annotation = Resource<Annotation>("PostHog.Annotation");

/** PostHog stores dates with its own precision, so compare instants. */
const sameInstant = (a: string, b: string | null | undefined) =>
  b != null && new Date(a).getTime() === new Date(b).getTime();

const toAttrs = Effect.fn(function* (project: string, annotation: Annotations.Annotation) {
  if (annotation.id === undefined) {
    return yield* new AnnotationUnexpectedResponse({
      message: `PostHog returned an annotation without an id in project ${project}`,
    });
  }
  return {
    id: annotation.id,
    project,
    content: annotation.content ?? "",
    date: annotation.date_marker ?? undefined,
  } satisfies AnnotationAttributes;
});

export const AnnotationProvider = () =>
  Provider.effect(
    Annotation,
    Effect.gen(function* () {
      const create = yield* Annotations.createAnnotation;
      const get = yield* Annotations.getAnnotation;
      const patch = yield* Annotations.updateAnnotationsPartial;

      const getById = (project: string, id: number) =>
        get({ project_id: project, id }).pipe(
          Effect.map((annotation) => (annotation.deleted ? undefined : annotation)),
          Effect.catchTag("NotFound", () => Effect.undefined),
        );

      const desiredBody = (props: AnnotationProps) => ({
        content: props.content,
        date_marker: props.date,
        scope: props.scope ?? "project",
        dashboard_id: props.dashboard ?? null,
        dashboard_item: props.insight ?? null,
        emoji: props.emoji ?? null,
      });

      const inSync = (body: ReturnType<typeof desiredBody>, annotation: Annotations.Annotation) =>
        annotation.content === body.content &&
        sameInstant(body.date_marker, annotation.date_marker) &&
        annotation.scope === body.scope &&
        (annotation.dashboard_id ?? null) === body.dashboard_id &&
        (annotation.dashboard_item ?? null) === body.dashboard_item &&
        (annotation.emoji ?? null) === body.emoji;

      return {
        stables: ["id", "project"],
        diff: Effect.fn(function* ({ news, output }) {
          if (!isResolved(news)) return undefined;
          if (output && String(news.project) !== output.project) {
            return { action: "replace" } as const;
          }
          return undefined;
        }),
        read: Effect.fn(function* ({ output }) {
          if (!output) return undefined;
          const annotation = yield* getById(output.project, output.id);
          return annotation ? yield* toAttrs(output.project, annotation) : undefined;
        }),
        reconcile: Effect.fn(function* ({ news, output }) {
          const project = String(news.project);
          const body = desiredBody(news);

          // Observe — by id in state only: annotations have no name.
          const annotation =
            output && output.project === project ? yield* getById(project, output.id) : undefined;

          // Ensure.
          if (!annotation) {
            return yield* toAttrs(project, yield* create({ project_id: project, ...body }));
          }

          // Sync.
          if (inSync(body, annotation)) return yield* toAttrs(project, annotation);
          const current = yield* toAttrs(project, annotation);
          return yield* toAttrs(
            project,
            yield* patch({ project_id: project, id: current.id, ...body }),
          );
        }),
        delete: Effect.fn(function* ({ output }) {
          // PostHog forbids hard deletes of annotations: soft-delete like the UI.
          yield* patch({ project_id: output.project, id: output.id, deleted: true }).pipe(
            Effect.catchTag("NotFound", () => Effect.void),
          );
        }),
      };
    }),
  );
