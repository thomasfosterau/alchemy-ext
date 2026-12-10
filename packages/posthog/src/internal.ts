/**
 * Helpers the PostHog providers share. Not part of the public API.
 */
import { deepEqual } from "alchemy/Diff";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Effect from "effect/Effect";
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

/**
 * Like {@link isSubset} for a map PostHog may hide values of (destination
 * credentials, secret function inputs). A key PostHog leaves out, or shows
 * as `{ secret: true }`, can't be compared with what is stored: it counts
 * as in sync when the desired value is the one the last deploy sent.
 */
export const matchesWithSecrets = (
  desired: Record<string, unknown> | undefined,
  observed: unknown,
  previous: Record<string, unknown> | undefined,
): boolean => {
  if (desired === undefined) return true;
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
    return hidden ? deepEqual(value, previous?.[key]) : isSubset(value, actual);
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
