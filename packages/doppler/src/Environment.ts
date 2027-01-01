import * as Doppler from "@distilled.cloud/doppler";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import { orUndefinedIfMissing } from "./Client.ts";
import { replaceOnChange } from "./Plan.ts";
import type { Providers } from "./Providers.ts";

export interface EnvironmentProps {
  /** The project's slug. */
  readonly project: string;
  /** The environment's slug, which also names its root config. Changing it replaces the environment. */
  readonly slug: string;
  /** The display name. */
  readonly name: string;
  readonly personalConfigs?: boolean | undefined;
}

export interface EnvironmentAttributes {
  readonly project: string;
  readonly slug: string;
  readonly name: string;
}

/**
 * An environment in a Doppler project. Doppler creates and deletes its root
 * config, named after the slug, along with it. One that already exists is
 * only taken over with `adopt(true)`.
 *
 * @resource
 *
 * @section Creating an environment
 * @example A staging environment
 * ```typescript
 * const staging = yield* Doppler.Environment("Staging", {
 *   project: project.slug,
 *   slug: "staging",
 *   name: "Staging",
 * });
 * ```
 */
export interface Environment extends Resource<
  "Doppler.Environment",
  EnvironmentProps,
  EnvironmentAttributes,
  never,
  Providers
> {}
export const Environment = Resource<Environment>("Doppler.Environment");

interface EnvironmentRecord {
  readonly id?: string | undefined;
  readonly name?: string | undefined;
}

const attributesOf = (
  props: Pick<EnvironmentProps, "project" | "slug" | "name">,
  environment: EnvironmentRecord | undefined,
): EnvironmentAttributes => ({
  project: props.project,
  slug: environment?.id ?? props.slug,
  name: environment?.name ?? props.name,
});

const getEnvironment = (project: string, environment: string) =>
  orUndefinedIfMissing(Doppler.getEnvironment({ project, environment })).pipe(
    Effect.map((response) => response?.environment),
  );

export const EnvironmentProvider = () =>
  Provider.succeed(Environment, {
    stables: ["project", "slug"],
    diff: ({ olds, news }) =>
      Effect.succeed(
        isResolved(news) ? replaceOnChange(olds, news, ["project", "slug"]) : undefined,
      ),
    read: Effect.fn(function* ({ olds, output }) {
      const environment = yield* getEnvironment(olds.project, output?.slug ?? olds.slug);

      if (environment === undefined) return undefined;
      const attributes = attributesOf(olds, environment);
      return output === undefined ? Unowned(attributes) : attributes;
    }),
    reconcile: Effect.fn(function* ({ news }) {
      const observed = yield* getEnvironment(news.project, news.slug);
      if (observed === undefined) {
        const created = yield* Doppler.createEnvironment({
          project: news.project,
          slug: news.slug,
          name: news.name,
          personal_configs: news.personalConfigs,
        });
        return attributesOf(news, created.environment);
      }
      if (observed.name === news.name && news.personalConfigs === undefined) {
        return attributesOf(news, observed);
      }
      const renamed = yield* Doppler.renameEnvironment({
        project: news.project,
        environment: news.slug,
        name: news.name,
        personal_configs: news.personalConfigs,
      });

      return attributesOf(news, renamed.environment);
    }),
    delete: Effect.fn(function* ({ olds, output }) {
      yield* orUndefinedIfMissing(
        Doppler.deleteEnvironment({ project: olds.project, environment: output.slug }),
      );
    }),
  });
