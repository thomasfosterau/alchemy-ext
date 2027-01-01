import * as Doppler from "@distilled.cloud/doppler";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { orUndefinedIfMissing } from "./Client.ts";
import { type ConfigRef, isRootConfig, replaceOnChange, sameInherits } from "./Plan.ts";
import type { Providers } from "./Providers.ts";

export interface ConfigProps {
  /** The project's slug. */
  readonly project: string;
  /** The environment's slug. */
  readonly environment: string;
  /**
   * The config's name. The environment's slug names its root config, which
   * Doppler creates and deletes with the environment; any other name is a
   * branch config. Changing it replaces the config.
   */
  readonly name: string;
  /** Whether other configs may inherit this one. Left out, it is not changed. */
  readonly inheritable?: boolean | undefined;
  /**
   * The configs this one inherits. Their order matters: it decides which one
   * wins when two hold the same secret. Left out, it is not changed.
   */
  readonly inherits?: ReadonlyArray<ConfigRef> | undefined;
}

export interface ConfigAttributes {
  readonly project: string;
  readonly environment: string;
  readonly name: string;
  readonly root: boolean;
  readonly inheritable: boolean;
  readonly inherits: ReadonlyArray<ConfigRef>;
}

/**
 * A Doppler config: an environment's root config, or a branch config, with its
 * inheritance. A root config is managed but never created or deleted here: its
 * environment does both. A config that already exists, as every root config
 * does, is only taken over with `adopt(true)`.
 *
 * @resource
 *
 * @section Inheriting configs
 * @example Staging inherits what every environment shares
 * ```typescript
 * const shared = yield* Doppler.Config("SharedConfig", {
 *   project: project.slug,
 *   environment: sharedEnvironment.slug,
 *   name: "shared",
 *   inheritable: true,
 * }).pipe(adopt(true));
 * const config = yield* Doppler.Config("StagingConfig", {
 *   project: project.slug,
 *   environment: staging.slug,
 *   name: "staging",
 *   inherits: [{ project: project.slug, config: shared.name }],
 * }).pipe(adopt(true));
 * ```
 */
export interface Config extends Resource<
  "Doppler.Config",
  ConfigProps,
  ConfigAttributes,
  never,
  Providers
> {}
export const Config = Resource<Config>("Doppler.Config");

interface ConfigRecord {
  readonly name?: string | undefined;
  readonly root?: boolean | undefined;
  readonly inheritable?: boolean | undefined;
  readonly inherits?:
    | ReadonlyArray<{ readonly project?: string | undefined; readonly config?: string | undefined }>
    | undefined;
}

const attributesOf = (props: ConfigProps, config: ConfigRecord): ConfigAttributes => ({
  project: props.project,
  environment: props.environment,
  name: config.name ?? props.name,
  root: config.root ?? isRootConfig(props.environment, props.name),
  inheritable: config.inheritable ?? false,
  inherits: (config.inherits ?? []).map((ref) => ({
    project: ref.project ?? props.project,
    config: ref.config ?? "",
  })),
});

const getConfig = (project: string, config: string) =>
  orUndefinedIfMissing(Doppler.getConfig({ project, config })).pipe(
    Effect.map((response) => response?.config),
  );

/** A root config was missing: its environment wasn't declared, or was deleted by hand. */
class RootConfigMissing extends Schema.TaggedError<
  RootConfigMissing,
  { readonly brand: unique symbol }
>()("RootConfigMissing", { project: Schema.String, config: Schema.String }) {
  override get message(): string {
    return `Doppler root config ${this.project}/${this.config} is missing: declare its environment first.`;
  }
}

/** Creates a branch config. A root config can't be created: its environment makes it. */
const createConfig = Effect.fn(function* (news: ConfigProps) {
  if (isRootConfig(news.environment, news.name)) {
    return yield* Effect.die(new RootConfigMissing({ project: news.project, config: news.name }));
  }
  const created = yield* Doppler.createConfig({
    project: news.project,
    environment: news.environment,
    name: news.name,
  });

  return created.config ?? {};
});

const syncInheritance = Effect.fn(function* (news: ConfigProps, current: ConfigAttributes) {
  let attributes = current;
  if (news.inheritable !== undefined && news.inheritable !== attributes.inheritable) {
    const response = yield* Doppler.configsInheritable({
      project: news.project,
      config: news.name,
      inheritable: news.inheritable,
    });
    attributes = attributesOf(news, response.config ?? { inheritable: news.inheritable });
  }
  if (news.inherits !== undefined && !sameInherits(news.inherits, attributes.inherits)) {
    const response = yield* Doppler.configsInherits({
      project: news.project,
      config: news.name,
      inherits: news.inherits.map((ref) => ({ project: ref.project, config: ref.config })),
    });
    attributes = attributesOf(news, response.config ?? { inherits: news.inherits });
  }

  return attributes;
});

export const ConfigProvider = () =>
  Provider.succeed(Config, {
    stables: ["project", "environment", "name", "root"],
    diff: ({ olds, news }) =>
      Effect.succeed(
        isResolved(news)
          ? replaceOnChange(olds, news, ["project", "environment", "name"])
          : undefined,
      ),
    read: Effect.fn(function* ({ olds, output }) {
      const config = yield* getConfig(olds.project, olds.name);

      if (config === undefined) return undefined;
      const attributes = attributesOf(olds, config);
      return output === undefined ? Unowned(attributes) : attributes;
    }),
    reconcile: Effect.fn(function* ({ news }) {
      const observed = (yield* getConfig(news.project, news.name)) ?? (yield* createConfig(news));
      return yield* syncInheritance(news, attributesOf(news, observed));
    }),
    delete: Effect.fn(function* ({ olds, output }) {
      if (output.root) return;
      yield* orUndefinedIfMissing(
        Doppler.deleteConfig({ project: olds.project, config: olds.name }),
      );
    }),
  });
