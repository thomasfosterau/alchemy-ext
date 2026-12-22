import { isResolved } from "alchemy/Diff";
import type { Input } from "alchemy/Input";
import * as Effect from "effect/Effect";

/** Where a repository setting lives. */
interface RepositoryScope {
  readonly owner: string;
  readonly repository: string;
}

/**
 * A settings resource's `diff`: moving it to another repository replaces it;
 * anything else is an update in place.
 */
export const diffRepository = <P extends RepositoryScope>(input: {
  readonly olds: P | undefined;
  readonly news: Input<P>;
}) =>
  Effect.sync(() => {
    const { olds, news } = input;
    return isResolved(news) &&
      olds !== undefined &&
      (olds.owner !== news.owner || olds.repository !== news.repository)
      ? { action: "replace" as const }
      : undefined;
  });

const SCOPE_KEYS: Array<"owner" | "repository"> = ["owner", "repository"];

/**
 * The lifecycle every repository setting shares: it lives at its repository,
 * reads back whatever is set there, and deleting it leaves the repository as
 * it is. Only `reconcile` differs.
 */
export const settingLifecycle = <A, E, R>(
  observe: (owner: string, repository: string) => Effect.Effect<A, E, R>,
) => ({
  stables: SCOPE_KEYS,
  diff: diffRepository,
  read: ({ olds }: { readonly olds: RepositoryScope }) => observe(olds.owner, olds.repository),
  delete: () => Effect.void,
});

/** A toggle to set: its name and the value it must take. */
interface Flip<K extends string> {
  readonly key: K;
  readonly enabled: boolean;
}

/**
 * The toggles whose live value differs from the desired one, in an order
 * that respects dependencies when `keys` lists a toggle before those that
 * need it: toggles turned off go last-to-first, then toggles turned on go
 * first-to-last. A desired value left `undefined` is not managed.
 */
export const flipsFor = <K extends string>(
  desired: { readonly [key in K]?: boolean | undefined },
  live: Readonly<Record<K, boolean>>,
  keys: ReadonlyArray<K>,
): ReadonlyArray<Flip<K>> => {
  const flips = keys.flatMap((key) => {
    const enabled = desired[key];
    return enabled === undefined || enabled === live[key] ? [] : [{ key, enabled }];
  });
  return [
    ...flips.filter((flip) => !flip.enabled).toReversed(),
    ...flips.filter((flip) => flip.enabled),
  ];
};
