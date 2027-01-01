import * as Doppler from "@distilled.cloud/doppler";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import { orUndefinedIfMissing } from "./Client.ts";
import { replaceOnChange } from "./Plan.ts";
import type { Providers } from "./Providers.ts";

export interface ProjectProps {
  /** The project's name, which Doppler also uses as its slug. Changing it replaces the project. */
  readonly name: string;
  readonly description?: string | undefined;
}

export interface ProjectAttributes {
  /** The project's slug, which every other Doppler call takes as `project`. */
  readonly slug: string;
  readonly name: string;
  readonly description: string;
}

/**
 * A Doppler project. One that already exists is only taken over with
 * `adopt(true)`.
 *
 * @resource
 *
 * @section Creating a project
 * @example A project with a description
 * ```typescript
 * const project = yield* Doppler.Project("Project", {
 *   name: "api",
 *   description: "The API",
 * });
 * ```
 */
export interface Project extends Resource<
  "Doppler.Project",
  ProjectProps,
  ProjectAttributes,
  never,
  Providers
> {}
export const Project = Resource<Project>("Doppler.Project");

const getProject = (project: string) =>
  orUndefinedIfMissing(Doppler.getProject({ project })).pipe(
    Effect.map((response) => response?.project),
  );

const attributesOf = (
  project: Doppler.CreateProjectResponseProject,
  fallbackName: string,
): ProjectAttributes => ({
  slug: project.id ?? fallbackName,
  name: project.name ?? fallbackName,
  description: project.description ?? "",
});

export const ProjectProvider = () =>
  Provider.succeed(Project, {
    stables: ["slug"],
    diff: ({ olds, news }) =>
      Effect.succeed(isResolved(news) ? replaceOnChange(olds, news, ["name"]) : undefined),
    read: Effect.fn(function* ({ olds, output }) {
      const project = yield* getProject(output?.slug ?? olds.name);

      if (project === undefined) return undefined;
      const attributes = attributesOf(project, olds.name);
      return output === undefined ? Unowned(attributes) : attributes;
    }),
    reconcile: Effect.fn(function* ({ news, output }) {
      const description = news.description ?? "";
      const observed = yield* getProject(output?.slug ?? news.name);
      if (observed === undefined) {
        const created = yield* Doppler.createProject({ name: news.name, description });
        return attributesOf(created.project ?? {}, news.name);
      }
      const attributes = attributesOf(observed, news.name);
      if (attributes.description === description) return attributes;
      const updated = yield* Doppler.updateProject({
        project: attributes.slug,
        name: news.name,
        description,
      });

      return attributesOf(updated.project ?? {}, news.name);
    }),
    delete: Effect.fn(function* ({ output }) {
      yield* orUndefinedIfMissing(Doppler.deleteProject({ project: output.slug }));
    }),
  });
