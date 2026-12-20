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
 * `NPM_OTP`, no `NPM_OTP_SECRET` and no terminal to ask on.
 */
export class NpmOtpRequired extends Data.TaggedError("NpmOtpRequired")<{
  readonly operation: string;
}> {
  override get message() {
    return `npm needs a one-time password to ${this.operation}. Run the deploy in a terminal to be prompted for one, set NPM_OTP to a current code, or set NPM_OTP_SECRET to a base32 TOTP secret.`;
  }
}

/**
 * Supplies npm one-time passwords for writes that need two-factor
 * authentication. npm refuses tokens that bypass 2FA for these writes
 * (trusted publishers, team access, package settings).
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

const decodeBase32 = (secret: string) => {
  const normalized = secret.replace(/[\s-]/g, "").replace(/=+$/, "").toUpperCase();
  if (!normalized) throw new Error("NPM_OTP_SECRET must not be empty");
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const bytes: number[] = [];
  let bits = 0;
  let value = 0;
  for (const character of normalized) {
    const index = alphabet.indexOf(character);
    if (index === -1) throw new Error("NPM_OTP_SECRET must be a base32 TOTP secret");
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((value >>> bits) & 0xff);
      value &= (1 << bits) - 1;
    }
  }
  return Uint8Array.from(bytes);
};

const totp = (secret: string, at: number) =>
  Effect.gen(function* () {
    const key = yield* Effect.promise(() =>
      crypto.subtle.importKey("raw", decodeBase32(secret), { name: "HMAC", hash: "SHA-1" }, false, [
        "sign",
      ]),
    );
    const message = new Uint8Array(8);
    let remaining = Math.floor(at / 30_000);
    for (let index = message.length - 1; index >= 0; index--) {
      message[index] = remaining % 256;
      remaining = Math.floor(remaining / 256);
    }
    const signature = new Uint8Array(
      yield* Effect.promise(() => crypto.subtle.sign("HMAC", key, message)),
    );
    const offset = signature[signature.length - 1]! & 0x0f;
    const binary = new DataView(signature.buffer).getUint32(offset, false) & 0x7fffffff;
    return Redacted.make((binary % 1_000_000).toString().padStart(6, "0"));
  });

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
 * then a current code derived from `NPM_OTP_SECRET`, otherwise a prompt on
 * the deploying terminal. A generated or prompted code is reused for a few
 * seconds so one resource's calls share it, and concurrent callers wait for
 * one code rather than each opening their own.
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
          const totpSecret = yield* Effect.orDie(Config.option(Config.Redacted("NPM_OTP_SECRET")));
          const now = yield* Clock.currentTimeMillis;
          const reuse = Option.filter(yield* Ref.get(cached), ({ at }) => now - at < REUSE_MS);
          if (Option.isSome(reuse)) return reuse.value.code;
          const code = Option.isSome(totpSecret)
            ? yield* totp(Redacted.value(totpSecret.value), now)
            : yield* prompt(operation);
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
