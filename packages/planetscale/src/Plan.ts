import * as Array from "effect/Array";
import * as Order from "effect/Order";

/** A claim a token must carry, as `claim=value`. */
export interface TrustCondition {
  readonly claim: string;
  readonly value: string;
}

/** An access a minted service token gets: on one database, or on the organization when `database` is left out. */
export interface TrustAccess {
  /**
   * The access's name, such as `connect_branch`. PlanetScale refuses a trust
   * that names `create_branch_password`, `create_production_branch_password`,
   * `write_service_tokens` or `write_oidc_trusts`.
   */
  readonly access: string;
  readonly database?: string | undefined;
}

/** An access as PlanetScale reports it. */
export interface ReportedAccess {
  readonly access: string;
  readonly resource_name?: string | undefined;
  readonly resource_type?: string | undefined;
}

const sortedKeys = (keys: ReadonlyArray<string>) => Array.sort(keys, Order.String);

const sameKeys = (left: ReadonlyArray<string>, right: ReadonlyArray<string>) => {
  const sortedRight = sortedKeys(right);
  return (
    left.length === right.length &&
    sortedKeys(left).every((key, index) => key === sortedRight[index])
  );
};

const conditionKey = (condition: TrustCondition) => `${condition.claim}=${condition.value}`;

/** Whether two condition lists require the same claims, in any order. */
export const sameConditions = (
  left: ReadonlyArray<TrustCondition>,
  right: ReadonlyArray<TrustCondition>,
): boolean => sameKeys(left.map(conditionKey), right.map(conditionKey));

const accessKey = (access: TrustAccess) => `${access.database ?? ""}:${access.access}`;

/** A reported access in the shape the props use: database accesses name their database. */
export const toTrustAccess = (access: ReportedAccess): TrustAccess =>
  access.resource_type === "Database" || access.resource_type === "database"
    ? { access: access.access, database: access.resource_name }
    : { access: access.access };

/** Whether two access lists grant the same accesses, in any order. */
export const sameAccesses = (
  left: ReadonlyArray<TrustAccess>,
  right: ReadonlyArray<TrustAccess>,
): boolean => sameKeys(left.map(accessKey), right.map(accessKey));
