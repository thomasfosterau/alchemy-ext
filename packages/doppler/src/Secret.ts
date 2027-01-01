import * as Doppler from "@distilled.cloud/doppler";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { orUndefinedIfMissing } from "./Client.ts";
import { replaceOnChange } from "./Plan.ts";
import type { Providers } from "./Providers.ts";

export interface SecretProps {
  /** The project's slug. */
  readonly project: string;
  /** The config's name. */
  readonly config: string;
  /** The secret's name, such as `CLOUDFLARE_API_TOKEN`. */
  readonly name: string;
  readonly value: Redacted.Redacted;
}

export interface SecretAttributes {
  readonly project: string;
  readonly config: string;
  readonly name: string;
  /** When the stack last wrote the value. */
  readonly updatedAt: string;
}

/**
 * One secret in a Doppler config, for a value the stack mints itself, so it
 * never passes through anyone's hands. The value is a prop and never an
 * attribute: nothing read from Doppler is stored. Alchemy keeps props in
 * state, with `Redacted` values encrypted when the state store has encryption
 * turned on. A change made in Doppler is not noticed; changing the value in the
 * stack writes it again. A secret that already exists is only taken over, and
 * overwritten, with `adopt(true)`.
 *
 * @resource
 *
 * @section Writing a secret
 * @example A token the stack minted
 * ```typescript
 * yield* Doppler.Secret("ApiToken", {
 *   project: project.slug,
 *   config: "staging",
 *   name: "API_TOKEN",
 *   value: token.value,
 * });
 * ```
 */
export interface Secret extends Resource<
  "Doppler.Secret",
  SecretProps,
  SecretAttributes,
  never,
  Providers
> {}
export const Secret = Resource<Secret>("Doppler.Secret");

const now = Effect.map(DateTime.now, DateTime.formatIso);

export const SecretProvider = () =>
  Provider.succeed(Secret, {
    stables: ["project", "config", "name"],
    diff: ({ olds, news }) =>
      Effect.succeed(
        isResolved(news) ? replaceOnChange(olds, news, ["project", "config", "name"]) : undefined,
      ),
    read: Effect.fn(function* ({ olds, output }) {
      const secret = yield* orUndefinedIfMissing(
        Doppler.getSecret({ project: olds.project, config: olds.config, name: olds.name }),
      );

      if (secret === undefined) return undefined;
      // Same fields as `reconcile`: the value is a prop, never an attribute, so
      // it must not be spread into state.
      return (
        output ??
        Unowned({ project: olds.project, config: olds.config, name: olds.name, updatedAt: "" })
      );
    }),
    reconcile: Effect.fn(function* ({ news }) {
      yield* Doppler.updateSecret({
        project: news.project,
        config: news.config,
        secrets: { [news.name]: Redacted.value(news.value) },
      });

      return { project: news.project, config: news.config, name: news.name, updatedAt: yield* now };
    }),
    delete: Effect.fn(function* ({ olds }) {
      yield* orUndefinedIfMissing(
        Doppler.deleteSecret({ project: olds.project, config: olds.config, name: olds.name }),
      );
    }),
  });
