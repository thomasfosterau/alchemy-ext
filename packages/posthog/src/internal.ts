/**
 * Helpers the PostHog providers share. Not part of the public API.
 */
import * as API from "@distilled.cloud/core/api";
import * as S from "@distilled.cloud/core/schema-lite";
import { Credentials } from "@distilled.cloud/posthog/Credentials";
import { PosthogServiceErrors } from "@distilled.cloud/posthog/Errors";
import * as Org from "@distilled.cloud/posthog/organizations";
import {
  PosthogProtocol,
  type PosthogOpContext,
  type PosthogOpError,
} from "@distilled.cloud/posthog/Protocol";
import { Retry } from "@distilled.cloud/posthog/Retry";
import * as T from "@distilled.cloud/posthog/Traits";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Mac from "effect/crypto/Mac";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";

/**
 * Whether every value set in `desired` is present in `observed`. PostHog
 * fills in defaults (`variant: null`, `payloads: {}`, server-side ids) when
 * it stores a config, so a deep equality check would see drift on every
 * deploy.
 */
export const isSubset = (desired: unknown, observed: unknown): boolean => {
  if (Array.isArray(desired)) {
    return (
      Array.isArray(observed) &&
      desired.length === observed.length &&
      desired.every((item, index) => isSubset(item, observed[index]))
    );
  }
  if (desired !== null && typeof desired === "object") {
    if (observed === null || typeof observed !== "object" || Array.isArray(observed)) {
      return false;
    }
    return Object.entries(desired).every(
      ([key, value]) =>
        value === undefined || isSubset(value, (observed as Record<string, unknown>)[key]),
    );
  }
  return desired === observed;
};

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/**
 * Whether `desired` leaves out something `previous` set, at any depth: a
 * key, or trailing array items. {@link isSubset} can't see a removal, since
 * a key missing from `desired` means "don't care", so a reconcile pairs it
 * with this against the body it sent last.
 */
export const dropsValue = (previous: unknown, desired: unknown): boolean => {
  if (Array.isArray(previous) && Array.isArray(desired)) {
    return (
      previous.length > desired.length ||
      desired.some((item, index) => dropsValue(previous[index], item))
    );
  }
  if (isPlainObject(previous) && isPlainObject(desired)) {
    return Object.entries(previous).some(
      ([key, value]) =>
        value !== undefined && (desired[key] === undefined || dropsValue(value, desired[key])),
    );
  }
  return false;
};

/**
 * Whether a field `desired` sets has lost something it held in `previous`,
 * the body the last deploy sent. A top-level field left out is unmanaged, so
 * dropping one counts as no change; inside a field the stack sets, the whole
 * value is the stack's, and a PATCH sends it complete.
 */
export const dropsNestedValue = (
  previous: Record<string, unknown> | undefined,
  desired: Record<string, unknown>,
): boolean =>
  previous !== undefined &&
  Object.entries(desired).some(([key, value]) => dropsValue(previous[key], value));

/**
 * HMAC-SHA256 digests of the values in a map PostHog may hide (destination
 * credentials, secret function inputs), by key. A resource keeps the digests
 * of what it last sent in its attributes, so it can tell whether a hidden
 * value changed without keeping the value itself in state.
 */
export type ValueDigests = Record<string, string>;

/** `record` with each `Redacted` value replaced by what it holds. */
export const revealValues = (
  record: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined =>
  record === undefined
    ? undefined
    : Object.fromEntries(
        Object.entries(record).map(([key, value]) => [
          key,
          Redacted.isRedacted(value) ? Redacted.value(value) : value,
        ]),
      );

const encoder = new TextEncoder();

const MacLive = Mac.layerWebCrypto.pipe(Layer.provide(SecureRandom.layerWebCrypto));

/**
 * Builds the function that digests a map's values. The HMAC key is the
 * PostHog API key the providers use, which never enters state, so a digest
 * in state can't be checked against guessed values. Values are digested
 * revealed; `scope` names the resource type, so equal values elsewhere
 * digest differently. A deploy with a different API key sees every hidden
 * value as changed and re-sends them once.
 */
export const makeDigestValues = Effect.gen(function* () {
  const credentials = yield* Credentials;
  return (scope: string, values: Record<string, unknown> | undefined) =>
    Effect.gen(function* () {
      if (values === undefined) return undefined;
      const { apiKey } = yield* credentials;
      const mac = yield* Mac.Mac;
      const key = yield* Mac.key(Mac.hmacSha256, encoder.encode(Redacted.value(apiKey)));
      const digests: ValueDigests = {};
      for (const [field, value] of Object.entries(revealValues(values)!)) {
        if (value === undefined) continue;
        const tag = yield* mac.sign(
          key,
          encoder.encode(
            `alchemy-posthog\u0000${scope}\u0000${field}\u0000${JSON.stringify(value)}`,
          ),
        );
        digests[field] = Hex.encode(tag);
      }
      return digests;
    }).pipe(Effect.provide(MacLive));
});

/**
 * Like {@link isSubset} for a map PostHog may hide values of (destination
 * credentials, secret function inputs). A key PostHog leaves out, or shows
 * as `{ secret: true }`, can't be compared with what is stored: it counts
 * as in sync when the desired value's digest is the one the last deploy
 * recorded. `desired` holds revealed values. A key the last deploy recorded
 * and `desired` drops counts as a change, so the PATCH sends the map without
 * it.
 */
export const matchesWithSecrets = (
  desired: Record<string, unknown> | undefined,
  observed: unknown,
  desiredDigests: ValueDigests | undefined,
  previousDigests: ValueDigests | undefined,
): boolean => {
  if (desired === undefined) return true;
  if (Object.keys(previousDigests ?? {}).some((key) => desiredDigests?.[key] === undefined)) {
    return false;
  }
  const seen = (observed ?? {}) as Record<string, unknown>;
  return Object.entries(desired).every(([key, value]) => {
    if (value === undefined) return true;
    const actual = seen[key];
    const hidden =
      actual === undefined ||
      (actual !== null &&
        typeof actual === "object" &&
        (actual as Record<string, unknown>).secret === true &&
        !("value" in (actual as Record<string, unknown>)));
    if (!hidden) return isSubset(value, actual);
    const previous = previousDigests?.[key];
    return previous !== undefined && previous === desiredDigests?.[key];
  });
};

/** Tags compare as sets. PostHog trims and lowercases them. */
export const sameTags = (desired: readonly string[] | undefined, observed: unknown) =>
  desired === undefined ||
  (Array.isArray(observed) &&
    normaliseTags(desired).join("\u0000") === normaliseTags(observed.map(String)).join("\u0000"));

const normaliseTags = (tags: readonly string[]) =>
  [...new Set(tags.map((tag) => tag.trim().toLowerCase()))].sort();

/** The value of a field the SDK may hand back redacted. */
export const reveal = (value: string | Redacted.Redacted<string> | undefined | null) =>
  value == null ? undefined : Redacted.isRedacted(value) ? Redacted.value(value) : value;

/** Drop `undefined` values, so a PATCH only names the fields a stack manages. */
export const defined = <T extends Record<string, unknown>>(body: T): Partial<T> =>
  Object.fromEntries(Object.entries(body).filter(([, value]) => value !== undefined)) as Partial<T>;

/** A page of a PostHog list endpoint. */
interface Page<A> {
  readonly results?: readonly A[] | undefined;
  readonly next?: string | null | undefined;
}

const PAGE_SIZE = 100;

/**
 * The first item of an offset-paginated PostHog list that matches, walking
 * pages until one does. The Distilled PostHog SDK declares no pagination
 * traits, so `.items()` isn't available.
 */
export const findFirst = <A, E, R>(
  page: (paging: { limit: number; offset: number }) => Effect.Effect<Page<A>, E, R>,
  predicate: (item: A) => boolean,
): Effect.Effect<A | undefined, E, R> =>
  Effect.gen(function* () {
    for (let offset = 0; ; offset += PAGE_SIZE) {
      const { results = [], next } = yield* page({ limit: PAGE_SIZE, offset });
      const match = results.find(predicate);
      if (match !== undefined) return match;
      if (!next || results.length === 0) return undefined;
    }
  });

/**
 * The only item of an offset-paginated PostHog list that matches, or
 * `undefined` when none or several do. For adopting by a name PostHog
 * doesn't keep unique: an ambiguous match is never claimed.
 */
export const findOnly = <A, E, R>(
  page: (paging: { limit: number; offset: number }) => Effect.Effect<Page<A>, E, R>,
  predicate: (item: A) => boolean,
): Effect.Effect<A | undefined, E, R> =>
  Effect.gen(function* () {
    let found: A | undefined;
    for (let offset = 0; ; offset += PAGE_SIZE) {
      const { results = [], next } = yield* page({ limit: PAGE_SIZE, offset });
      for (const item of results) {
        if (!predicate(item)) continue;
        if (found !== undefined) return undefined;
        found = item;
      }
      if (!next || results.length === 0) return found;
    }
  });

/** A name from props, or a generated physical name. */
export const nameOrPhysical = (name: string | undefined, id: string, instanceId: string) =>
  name ? Effect.succeed(name) : createPhysicalName({ id, instanceId });

/*
 * Project tokens. The Distilled PostHog SDK covers resetting a project's
 * public token (`organizationsProjectsResetTokenPartialUpdate`), but has no
 * operation that rotates the secret token, and its project schema leaves out
 * `secret_api_token` and `secret_api_token_backup`. PostHog's API reference
 * documents both only on the deprecated `/environments/` endpoints, which
 * Distilled dropped in rc.15 along with the rest of them. These two
 * operations fill that gap with Distilled's protocol, credentials, retry
 * policy and error classes, so callers handle them like any generated
 * operation. Replace them with Distilled operations once it has some.
 *
 * Since environments were folded into projects, a project's environment
 * has the project's id, so `id` here is the project id.
 */

/** A project's secret tokens. PostHog shows both in full. */
export interface SecretTokens {
  readonly secret_api_token?: string | Redacted.Redacted<string> | null | undefined;
  readonly secret_api_token_backup?: string | Redacted.Redacted<string> | null | undefined;
}

// Schema-lite constructors are untyped; the casts below give the operations
// their types, as Distilled's generated modules do.
const environmentRequest = (method: "GET" | "PATCH", path: string, identifier: string): S.Top =>
  S.suspend(() =>
    S.Struct({
      project_id: S.String.pipe(T.Label()),
      id: S.String.pipe(T.Label()),
    }).pipe(
      T.Http({
        method,
        uri: `/api/projects/{project_id}/environments/{id}/${path}`,
        code: 200,
      }),
    ),
  ).annotate({ identifier });

// Only the token fields: the rest of the environment is ignored. Marking
// them sensitive makes the SDK return them `Redacted`, and keeps them out of
// parse errors.
const secretTokens = (): S.Top =>
  S.suspend(() =>
    S.Struct({
      secret_api_token: S.optional(S.NullOr(S.String).pipe(T.SensitiveValue({}))),
      secret_api_token_backup: S.optional(S.NullOr(S.String).pipe(T.SensitiveValue({}))),
    }),
  ).annotate({ identifier: "ProjectSecretTokens" });

const TELEMETRY = {
  system: "posthog-api",
  responseHeaders: [
    { header: "x-request-id", name: "http.response.header.x-request-id", transform: "list" },
    { header: "request-id", name: "http.response.header.request-id", transform: "list" },
  ],
  prefix: "PostHog",
  service: "Environments",
  labels: "posthog",
  propagate: "w3c",
} as const;

interface EnvironmentRequest {
  /** Project id. */
  readonly project_id: string;
  /** Environment id: the project id. */
  readonly id: string;
}

type EnvironmentError = Org.BadRequest | Org.Forbidden | Org.NotFound | PosthogOpError;

/**
 * GET /api/projects/{project_id}/environments/{id}/, the project's secret
 * tokens. Deprecated by PostHog; Distilled has no replacement.
 */
export const getSecretTokens: API.OperationMethod<
  EnvironmentRequest,
  SecretTokens,
  EnvironmentError,
  PosthogOpContext
> = API.make(() => ({
  input: environmentRequest(
    "GET",
    "",
    "GetProjectSecretTokensRequest",
  ) as S.Schema<EnvironmentRequest>,
  output: secretTokens() as S.Schema<SecretTokens>,
  errors: [Org.BadRequest, Org.Forbidden, Org.NotFound],
  serviceErrors: PosthogServiceErrors,
  protocol: PosthogProtocol,
  retry: Retry,
  telemetry: TELEMETRY,
  span: "GetProjectSecretTokens",
}));

/**
 * PATCH /api/projects/{project_id}/environments/{id}/rotate_secret_token/:
 * makes a new secret token and keeps the old one as the backup until it is
 * deleted in the UI. Deprecated by PostHog, which documents no other route
 * for it; Distilled has no operation for it at all.
 *
 * Not retried: a retry after a lost response would rotate twice and drop
 * the token callers still use from the backup.
 */
export const rotateSecretToken: API.OperationMethod<
  EnvironmentRequest,
  SecretTokens,
  EnvironmentError,
  PosthogOpContext
> = API.make(() => ({
  input: environmentRequest(
    "PATCH",
    "rotate_secret_token/",
    "RotateProjectSecretTokenRequest",
  ) as S.Schema<EnvironmentRequest>,
  output: secretTokens() as S.Schema<SecretTokens>,
  errors: [Org.BadRequest, Org.Forbidden, Org.NotFound],
  serviceErrors: PosthogServiceErrors,
  protocol: PosthogProtocol,
  telemetry: TELEMETRY,
  span: "RotateProjectSecretToken",
}));
