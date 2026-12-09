import * as Interaction from "alchemy/Interaction";
import * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";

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

/**
 * The default {@link NpmOtp}: `NPM_OTP` when set, otherwise a prompt on
 * the deploying terminal. A code is reused for a few seconds so one
 * resource's calls share it.
 */
export const NpmOtpLive = Layer.sync(NpmOtp, () => {
  let cached: { code: Redacted.Redacted<string>; at: number } | undefined;
  return {
    code: (operation) =>
      Effect.gen(function* () {
        if (cached && Date.now() - cached.at < REUSE_MS) return cached.code;
        const fromEnv = process.env.NPM_OTP;
        const code = fromEnv
          ? Redacted.make(fromEnv)
          : yield* Effect.serviceOption(Interaction.Interaction).pipe(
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
                        Effect.catchTag("NonInteractiveTerminal", () =>
                          Effect.fail(new NpmOtpRequired({ operation })),
                        ),
                        Effect.catchTag("TerminalCancelled", () =>
                          Effect.fail(new NpmOtpRequired({ operation })),
                        ),
                      ),
              ),
            );
        cached = { code, at: Date.now() };
        return code;
      }),
  };
});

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
