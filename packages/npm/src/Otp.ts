import * as Interaction from "alchemy/Interaction";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Ref from "effect/Ref";
import * as Semaphore from "effect/Semaphore";

/**
 * npm wants a one-time password for this write and none could be had: no
 * `NPM_OTP` and no terminal to ask on.
 */
export class NpmOtpRequired extends Data.TaggedError("NpmOtpRequired")<{
  readonly operation: string;
}> {
  override get message() {
    return `npm needs a one-time password to ${this.operation}. Run the deploy in a terminal to be prompted for one, or set NPM_OTP to a current code.`;
  }
}

/**
 * Supplies npm one-time passwords for writes that need two-factor
 * authentication. npm refuses tokens that bypass 2FA for these writes
 * (trusted publishers, team access, package settings), so a person has to
 * be in the loop.
 */
export class NpmOtp extends Context.Service<
  NpmOtp,
  {
    /** A current code. `operation` completes "npm needs a code to ...". */
    readonly code: (operation: string) => Effect.Effect<Redacted.Redacted<string>, NpmOtpRequired>;
  }
>()("NpmOtp") {}

/** How long a code is reused for. TOTP codes roll every 30 seconds. */
const REUSE_MS = 20_000;

const prompt = (operation: string) =>
  Effect.serviceOption(Interaction.Interaction).pipe(
    Effect.flatMap((interaction) =>
      Option.isNone(interaction)
        ? Effect.fail(new NpmOtpRequired({ operation }))
        : interaction.value.prompt
            .password({
              message: `npm one-time password to ${operation}`,
              validate: (value) =>
                /^\d{6,8}$/.test(value.trim()) ? undefined : "Enter the 6-digit code",
            })
            .pipe(
              Effect.map((value) => Redacted.make(value.trim())),
              Effect.catchTags({
                NonInteractiveTerminal: () => Effect.fail(new NpmOtpRequired({ operation })),
                TerminalCancelled: () => Effect.fail(new NpmOtpRequired({ operation })),
              }),
            ),
    ),
  );

/**
 * The default {@link NpmOtp}: `NPM_OTP` from the `ConfigProvider` when set,
 * otherwise a prompt on the deploying terminal. A prompted code is reused
 * for a few seconds so one resource's calls share it, and concurrent callers
 * wait for one prompt rather than each opening their own.
 */
export const NpmOtpLive = Layer.effect(
  NpmOtp,
  Effect.gen(function* () {
    const cached = yield* Ref.make(Option.none<{ code: Redacted.Redacted<string>; at: number }>());
    const semaphore = yield* Semaphore.make(1);
    return {
      code: (operation) =>
        Effect.gen(function* () {
          // An optional string can only fail to load if the provider itself
          // is broken, which is a defect rather than a missing code.
          const fromConfig = yield* Effect.orDie(Config.option(Config.Redacted("NPM_OTP")));
          if (Option.isSome(fromConfig)) return fromConfig.value;
          const now = yield* Clock.currentTimeMillis;
          const reuse = Option.filter(yield* Ref.get(cached), ({ at }) => now - at < REUSE_MS);
          if (Option.isSome(reuse)) return reuse.value.code;
          const code = yield* prompt(operation);
          const at = yield* Clock.currentTimeMillis;
          yield* Ref.set(cached, Option.some({ code, at }));
          return code;
        }).pipe(Semaphore.withPermit(semaphore)),
    };
  }),
);

/** A fixed {@link NpmOtp}, e.g. for tests or a code fetched elsewhere. */
export const fromCode = (code: string | Redacted.Redacted<string>) =>
  Layer.succeed(NpmOtp, {
    code: () => Effect.succeed(Redacted.isRedacted(code) ? code : Redacted.make(code)),
  });

interface MaybeOtpError {
  readonly _tag: string;
  readonly message?: string;
  readonly headers?: Record<string, string>;
}

/**
 * Whether an error is npm asking for a one-time password: a 401 (or 403)
 * with `WWW-Authenticate: OTP` or a message naming it.
 */
export const isOtpRequired = (error: MaybeOtpError) =>
  (error._tag === "Unauthorized" || error._tag === "Forbidden") &&
  (/otp/i.test(error.headers?.["www-authenticate"] ?? "") ||
    /one-time pass|\botp\b/i.test(error.message ?? ""));

/**
 * Run an npm write, and when npm answers that it needs a one-time password,
 * get one from {@link NpmOtp} and run it again with the `npm-otp` header.
 * For operations whose generated request has no `npmOtp` member.
 */
export const withOtp =
  (operation: string) =>
  <A, E extends MaybeOtpError, R>(
    self: Effect.Effect<A, E, R>,
  ): Effect.Effect<A, E | NpmOtpRequired, R | NpmOtp | HttpClient.HttpClient> =>
    self.pipe(
      Effect.catchIf(isOtpRequired, () =>
        Effect.gen(function* () {
          const otp = yield* (yield* NpmOtp).code(operation);
          return yield* self.pipe(
            Effect.updateService(HttpClient.HttpClient, (client) =>
              HttpClient.mapRequest(
                client,
                HttpClientRequest.setHeader("npm-otp", Redacted.value(otp)),
              ),
            ),
          );
        }),
      ),
    );
