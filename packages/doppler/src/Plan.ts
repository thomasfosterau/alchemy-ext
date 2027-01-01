import * as Array from "effect/Array";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Record from "effect/Record";

/** A reference to one config, as Doppler's inheritance API takes it. */
export interface ConfigRef {
  readonly project: string;
  readonly config: string;
}

/**
 * `{ action: "replace" }` when any of `keys` differs between the old and new
 * props, else `undefined`. With no old props (a create) nothing is replaced.
 */
export const replaceOnChange = <P extends object>(
  olds: P | undefined,
  news: P,
  keys: ReadonlyArray<keyof P>,
): { readonly action: "replace" } | undefined =>
  olds !== undefined && keys.some((key) => olds[key] !== news[key])
    ? { action: "replace" }
    : undefined;

/**
 * `{ action: "noop" }` when `same` says the previous props ask for what the
 * new ones do, such as a list in another order, else `undefined`, which leaves
 * the decision to alchemy.
 */
export const noopWhen = <P extends object>(
  olds: P | undefined,
  same: (previous: P) => boolean,
): { readonly action: "noop" } | undefined =>
  olds !== undefined && same(olds) ? { action: "noop" } : undefined;

const sortedStrings = (values: ReadonlyArray<string>) => Array.sort(values, Order.String);

/** Whether two lists hold the same strings, in any order. */
export const sameSet = (left: ReadonlyArray<string>, right: ReadonlyArray<string>): boolean => {
  const sortedRight = sortedStrings(right);
  return (
    left.length === right.length &&
    sortedStrings(left).every((value, index) => value === sortedRight[index])
  );
};

const refKey = (ref: ConfigRef) => `${ref.project}/${ref.config}`;

/** Whether two inheritance lists name the same configs. Their order decides which one wins. */
export const sameInherits = (
  left: ReadonlyArray<ConfigRef>,
  right: ReadonlyArray<ConfigRef>,
): boolean => {
  const rightKeys = Array.map(right, refKey);
  return (
    left.length === right.length && left.every((ref, index) => refKey(ref) === rightKeys[index])
  );
};

/** Whether two OIDC claim maps allow the same values for the same claims. */
export const sameClaims = (
  left: Readonly<Record<string, ReadonlyArray<string>>>,
  right: Readonly<Record<string, ReadonlyArray<string>>>,
): boolean =>
  sameSet(Record.keys(left), Record.keys(right)) &&
  Record.every(left, (values, claim) =>
    Option.exists(Record.get(right, claim), (others) => sameSet(values, others)),
  );

/** A root config is named after its environment's slug and can't be created or deleted. */
export const isRootConfig = (environment: string, name: string): boolean => environment === name;
