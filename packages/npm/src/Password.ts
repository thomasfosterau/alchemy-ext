import * as Interaction from "alchemy/Interaction";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Ref from "effect/Ref";
import * as Semaphore from "effect/Semaphore";

/** npm wants the account password and none could be had. */
export class NpmPasswordRequired extends Data.TaggedError("NpmPasswordRequired")<{
  readonly operation: string;
}> {
  override get message() {
    return `npm needs your account password to ${this.operation}. Run the deploy in a terminal to be prompted for it, or set NPM_PASSWORD.`;
  }
}

/**
 * Supplies the npm account password, which the registry asks for when
 * creating an access token. It is never stored in state.
 */
export class NpmPassword extends Context.Service<
  NpmPassword,
  {
    /** The password. `operation` completes "npm needs your password to ...". */
    readonly password: (
      operation: string,
    ) => Effect.Effect<Redacted.Redacted<string>, NpmPasswordRequired>;
  }
>()("NpmPassword") {}

const prompt = (operation: string) =>
  Effect.serviceOption(Interaction.Interaction).pipe(
    Effect.flatMap((interaction) =>
      Option.isNone(interaction)
        ? Effect.fail(new NpmPasswordRequired({ operation }))
        : interaction.value.prompt
            .password({ message: `npm account password to ${operation}` })
            .pipe(
              Effect.map((value) => Redacted.make(value)),
              Effect.catchTags({
                NonInteractiveTerminal: () => Effect.fail(new NpmPasswordRequired({ operation })),
                TerminalCancelled: () => Effect.fail(new NpmPasswordRequired({ operation })),
              }),
            ),
    ),
  );

/**
 * The default {@link NpmPassword}: `NPM_PASSWORD` from the `ConfigProvider`
 * when set, otherwise a prompt on the deploying terminal, asked once per
 * deploy. Concurrent callers wait for that one prompt; a failed or cancelled
 * prompt is not cached, so a later caller asks again.
 */
export const NpmPasswordLive = Layer.effect(
  NpmPassword,
  Effect.gen(function* () {
    const cached = yield* Ref.make(Option.none<Redacted.Redacted<string>>());
    const semaphore = yield* Semaphore.make(1);
    return {
      password: (operation) =>
        Effect.gen(function* () {
          // An optional string can only fail to load if the provider itself
          // is broken, which is a defect rather than a missing password.
          const fromConfig = yield* Effect.orDie(Config.option(Config.Redacted("NPM_PASSWORD")));
          if (Option.isSome(fromConfig)) return fromConfig.value;
          const known = yield* Ref.get(cached);
          if (Option.isSome(known)) return known.value;
          const password = yield* prompt(operation);
          yield* Ref.set(cached, Option.some(password));
          return password;
        }).pipe(Semaphore.withPermit(semaphore)),
    };
  }),
);

/** A fixed {@link NpmPassword}, e.g. one read from a secret store. */
export const fromPassword = (password: string | Redacted.Redacted<string>) =>
  Layer.succeed(NpmPassword, {
    password: () =>
      Effect.succeed(Redacted.isRedacted(password) ? password : Redacted.make(password)),
  });
