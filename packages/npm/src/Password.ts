import * as Interaction from "alchemy/Interaction";
import * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";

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

/**
 * The default {@link NpmPassword}: `NPM_PASSWORD` when set, otherwise a
 * prompt on the deploying terminal, asked once per deploy.
 */
export const NpmPasswordLive = Layer.sync(NpmPassword, () => {
  let cached: Redacted.Redacted<string> | undefined;
  return {
    password: (operation) =>
      Effect.gen(function* () {
        if (cached) return cached;
        const fromEnv = process.env.NPM_PASSWORD;
        const password = fromEnv
          ? Redacted.make(fromEnv)
          : yield* Effect.serviceOption(Interaction.Interaction).pipe(
              Effect.flatMap((interaction) =>
                Option.isNone(interaction)
                  ? Effect.fail(new NpmPasswordRequired({ operation }))
                  : interaction.value.prompt
                      .password({ message: `npm account password to ${operation}` })
                      .pipe(
                        Effect.map((value) => Redacted.make(value)),
                        Effect.catchTag("NonInteractiveTerminal", () =>
                          Effect.fail(new NpmPasswordRequired({ operation })),
                        ),
                        Effect.catchTag("TerminalCancelled", () =>
                          Effect.fail(new NpmPasswordRequired({ operation })),
                        ),
                      ),
              ),
            );
        cached = password;
        return password;
      }),
  };
});

/** A fixed {@link NpmPassword}, e.g. one read from a secret store. */
export const fromPassword = (password: string | Redacted.Redacted<string>) =>
  Layer.succeed(NpmPassword, {
    password: () =>
      Effect.succeed(Redacted.isRedacted(password) ? password : Redacted.make(password)),
  });
