import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";

/** Resolves a call that fails with Doppler's 404 to `undefined`; other failures pass through. */
export const orUndefinedIfMissing = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.catchIf(
      (error: E) => Predicate.isTagged(error, "NotFound"),
      () => Effect.undefined,
    ),
  );
