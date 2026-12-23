import { Credentials } from "@distilled.cloud/npm/Credentials";
import { assert, describe, expect, it } from "@effect/vitest";
import * as Otp from "@thomasfosterau/alchemy-npm/Otp";
import * as Password from "@thomasfosterau/alchemy-npm/Password";
import * as Registry from "@thomasfosterau/alchemy-npm/Registry";
import * as Interaction from "alchemy/Interaction";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as TestClock from "effect/testing/TestClock";
import { serve } from "../../../test/serve.ts";

// Offline suite: the hand-written registry operations against an in-memory
// stand-in for the registry, and the one-time password and password
// services against a stub terminal and a test ConfigProvider.

const packuments = new Map<string, Record<string, unknown>>();
const puts: Array<{ path: string; body: unknown }> = [];

const server = await serve(async (request) => {
  const path = new URL(request.url).pathname;
  const name = decodeURIComponent(path.slice(1)).replace(/\/-rev\/.*$/, "");
  if (request.method === "PUT") {
    puts.push({ path, body: await request.json() });
    return Response.json({ ok: true });
  }
  const packument = packuments.get(name);
  return packument
    ? Response.json(packument)
    : Response.json({ error: "Not found" }, { status: 404 });
});

const RegistryLive = Layer.mergeAll(
  Layer.succeed(
    Credentials,
    Effect.succeed({
      token: Redacted.make("npm_offline"),
      registryUrl: `http://localhost:${server.port}`,
    }),
  ),
  FetchHttpClient.layer,
);

const registry = Effect.provide(RegistryLive);

describe("Registry", () => {
  it.live("reads a packument and writes back the fields it does not model", () =>
    Effect.gen(function* () {
      packuments.set("widget", {
        _id: "widget",
        _rev: "3-abc",
        name: "widget",
        "dist-tags": { latest: "1.0.0" },
        maintainers: [{ name: "ada", email: "ada@example.com", extra: 1 }],
        versions: { "1.0.0": { name: "widget", version: "1.0.0", dist: { shasum: "x" } } },
      });
      const packument = yield* registry(Registry.readPackument("widget"));
      expect(packument._rev).toBe("3-abc");
      expect(packument["dist-tags"]).toEqual({ latest: "1.0.0" });

      const version = packument.versions?.["1.0.0"];
      assert.isDefined(version);
      version.deprecated = "Use gadget";
      const before = puts.length;
      yield* registry(Registry.putPackument({ package: "widget", body: packument }));
      expect(puts.slice(before)).toEqual([
        {
          path: "/widget",
          body: {
            _id: "widget",
            _rev: "3-abc",
            name: "widget",
            "dist-tags": { latest: "1.0.0" },
            maintainers: [{ name: "ada", email: "ada@example.com", extra: 1 }],
            versions: {
              "1.0.0": {
                name: "widget",
                version: "1.0.0",
                dist: { shasum: "x" },
                deprecated: "Use gadget",
              },
            },
          },
        },
      ]);
    }),
  );

  it.live("fails to decode a packument without a revision", () =>
    Effect.gen(function* () {
      packuments.set("norev", { _id: "norev", name: "norev" });
      const error = yield* Effect.flip(registry(Registry.readPackument("norev")));
      expect(error._tag).toBe("NpmParseError");
    }),
  );

  it.live("fails NotFound for an unknown package", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(registry(Registry.readPackument("missing")));
      expect(error._tag).toBe("NotFound");
    }),
  );
});

/** A terminal whose password prompt answers `answer` and counts its calls. */
const terminal = (answer: string) => {
  const prompts: string[] = [];
  // SAFETY: the services under test only call `prompt.password`.
  const interaction = {
    prompt: {
      password: (options: Interaction.PasswordInputOptions) =>
        Effect.sync(() => prompts.push(options.message)).pipe(
          Effect.andThen(Effect.sleep("1 second")),
          Effect.as(answer),
        ),
    },
  } as unknown as Interaction.Interaction["Service"];
  return { prompts, layer: Layer.succeed(Interaction.Interaction, interaction) };
};

const env = (vars: Record<string, string>) =>
  Layer.succeed(ConfigProvider.ConfigProvider, ConfigProvider.fromEnv({ env: vars }));

describe("NpmOtpLive", () => {
  const code = (operation: string) => Effect.flatMap(Otp.NpmOtp, (otp) => otp.code(operation));

  it.effect("uses NPM_OTP without prompting", () =>
    Effect.gen(function* () {
      const { prompts, layer } = terminal("123456");
      const value = yield* code("publish").pipe(
        Effect.provide(Otp.NpmOtpLive),
        Effect.provide(Layer.merge(layer, env({ NPM_OTP: "654321" }))),
      );
      expect(Redacted.value(value)).toBe("654321");
      expect(prompts).toEqual([]);
    }),
  );

  it.effect("derives current codes from NPM_OTP_SECRET", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(59_000);
      const first = yield* code("publish");
      expect(Redacted.value(first)).toBe("287082");

      yield* TestClock.setTime(1_111_111_109_000);
      const second = yield* code("publish");
      expect(Redacted.value(second)).toBe("081804");
    }).pipe(
      Effect.provide(Otp.NpmOtpLive),
      Effect.provide(env({ NPM_OTP_SECRET: "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ" })),
    ),
  );

  it.effect("prompts once for concurrent callers, and again after the reuse window", () =>
    Effect.gen(function* () {
      const { prompts, layer } = terminal(" 123456 ");
      yield* Effect.gen(function* () {
        const both = yield* Effect.forkChild(
          Effect.all([code("add a team"), code("grant access")], { concurrency: 2 }),
        );
        yield* TestClock.adjust("2 seconds");
        const [first, second] = yield* Fiber.join(both);
        expect(Redacted.value(first)).toBe("123456");
        expect(Redacted.value(second)).toBe("123456");
        expect(prompts).toHaveLength(1);

        yield* TestClock.adjust("10 seconds");
        yield* code("within the window");
        expect(prompts).toHaveLength(1);

        yield* TestClock.adjust("20 seconds");
        const later = yield* Effect.forkChild(code("after the window"));
        yield* TestClock.adjust("1 second");
        yield* Fiber.join(later);
        expect(prompts).toHaveLength(2);
      }).pipe(Effect.provide(Otp.NpmOtpLive), Effect.provide(Layer.merge(layer, env({}))));
    }),
  );

  it.effect("fails NpmOtpRequired with no code or secret and no terminal", () =>
    Effect.gen(function* () {
      const error = yield* code("publish").pipe(
        Effect.provide(Otp.NpmOtpLive),
        Effect.provide(env({})),
        Effect.flip,
      );
      expect(error._tag).toBe("NpmOtpRequired");
    }),
  );
});

describe("NpmPasswordLive", () => {
  const password = (operation: string) =>
    Effect.flatMap(Password.NpmPassword, (service) => service.password(operation));

  it.effect("uses NPM_PASSWORD without prompting", () =>
    Effect.gen(function* () {
      const { prompts, layer } = terminal("hunter2");
      const value = yield* password("create a token").pipe(
        Effect.provide(Password.NpmPasswordLive),
        Effect.provide(Layer.merge(layer, env({ NPM_PASSWORD: "from-config" }))),
      );
      expect(Redacted.value(value)).toBe("from-config");
      expect(prompts).toEqual([]);
    }),
  );

  it.effect("prompts once for the whole deploy, however many callers", () =>
    Effect.gen(function* () {
      const { prompts, layer } = terminal("hunter2");
      yield* Effect.gen(function* () {
        const both = yield* Effect.forkChild(
          Effect.all([password("create a token"), password("create another")], {
            concurrency: 2,
          }),
        );
        yield* TestClock.adjust("2 seconds");
        const values = yield* Fiber.join(both);
        expect(values.map(Redacted.value)).toEqual(["hunter2", "hunter2"]);
        yield* TestClock.adjust("1 hour");
        yield* password("create a third");
        expect(prompts).toHaveLength(1);
      }).pipe(
        Effect.provide(Password.NpmPasswordLive),
        Effect.provide(Layer.merge(layer, env({}))),
      );
    }),
  );
});
