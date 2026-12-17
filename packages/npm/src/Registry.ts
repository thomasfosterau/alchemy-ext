/**
 * Registry operations that `@distilled.cloud/npm` lacks or addresses wrongly,
 * built the way its generated operations are (same protocol, credentials,
 * errors and retry policy) so each one can be swapped for the generated
 * operation once distilled has it.
 *
 * - Teams: distilled sends team deletion and memberships to
 *   `/-/org/{org}/{team}`; the registry (and npm's own `libnpmteam`) uses
 *   `/-/team/{org}/{team}`.
 * - Dist-tags, user profiles and packument reads/writes (owners,
 *   deprecations) are not in the distilled spec at all. Their paths follow
 *   npm's own `npm dist-tag`, `npm owner` and `npm deprecate`.
 *
 * @internal
 */
import * as API from "@distilled.cloud/core/api";
import * as ResponseValidation from "@distilled.cloud/core/response-validation";
import * as S from "@distilled.cloud/core/schema-lite-typed";
import { Conflict, NotFound, NpmServiceErrors } from "@distilled.cloud/npm/Errors";
import { NpmProtocol, type NpmOpContext, type NpmOpError } from "@distilled.cloud/npm/Protocol";
import * as Retry from "@distilled.cloud/npm/Retry";
import * as T from "@distilled.cloud/npm/Traits";
import * as Effect from "effect/Effect";
import * as P from "effect/Predicate";

const TELEMETRY = {
  system: "npm-api",
  responseHeaders: [],
  prefix: "Npm",
  service: "Registry",
  labels: "npm",
  propagate: "w3c",
} as const;

type Op<I, O, E = never> = API.OperationMethod<I, O, E | NpmOpError, NpmOpContext>;

/**
 * An operation from typed schemas (`schema-lite-typed`), so each export's
 * declared `Op<I, O>` must match what its schemas decode.
 */
const op = <I extends S.Top, O extends S.Top, const E extends ReadonlyArray<API.ApiErrorClass>>(
  span: string,
  input: () => I,
  output: () => O,
  errors: E,
) =>
  API.make(() => ({
    input: S.suspend(input),
    output: S.suspend(output),
    errors,
    serviceErrors: NpmServiceErrors,
    protocol: NpmProtocol,
    retry: Retry.Retry,
    telemetry: TELEMETRY,
    span,
  }));

const Empty = () => S.Struct({});
const StringList = () => S.Array(S.String).pipe(T.RawResponseRoot());
const StringMap = () => S.Record(S.String, S.String).pipe(T.RawResponseRoot());

//#region Teams

export interface TeamRef {
  orgName: string;
  teamName: string;
}

/** Delete a team. */
export const deleteTeam: Op<TeamRef, {}, NotFound> = op(
  "DeleteTeam",
  () =>
    S.Struct({
      orgName: S.String.pipe(T.Label()),
      teamName: S.String.pipe(T.Label()),
    }).pipe(T.Http({ method: "DELETE", uri: "/-/team/{orgName}/{teamName}", code: 200 })),
  Empty,
  [NotFound],
);

/** Usernames of a team's members. */
export const listTeamMembers: Op<TeamRef, ReadonlyArray<string>, NotFound> = op(
  "ListTeamMembers",
  () =>
    S.Struct({
      orgName: S.String.pipe(T.Label()),
      teamName: S.String.pipe(T.Label()),
    }).pipe(T.Http({ method: "GET", uri: "/-/team/{orgName}/{teamName}/user", code: 200 })),
  StringList,
  [NotFound],
);

/** Add an organization member to a team. */
export const addTeamMember: Op<TeamRef & { user: string }, {}, NotFound> = op(
  "AddTeamMember",
  () =>
    S.Struct({
      orgName: S.String.pipe(T.Label()),
      teamName: S.String.pipe(T.Label()),
      user: S.String,
    }).pipe(T.Http({ method: "PUT", uri: "/-/team/{orgName}/{teamName}/user", code: 200 })),
  Empty,
  [NotFound],
);

/** Remove a user from a team. */
export const removeTeamMember: Op<TeamRef & { user: string }, {}, NotFound> = op(
  "RemoveTeamMember",
  () =>
    S.Struct({
      orgName: S.String.pipe(T.Label()),
      teamName: S.String.pipe(T.Label()),
      user: S.String,
    }).pipe(T.Http({ method: "DELETE", uri: "/-/team/{orgName}/{teamName}/user", code: 200 })),
  Empty,
  [NotFound],
);

//#endregion

//#region Dist-tags

/** A package's dist-tags, tag to version. */
export const getDistTags: Op<{ package: string }, Record<string, string>, NotFound> = op(
  "GetDistTags",
  () =>
    S.Struct({ package: S.String.pipe(T.Label()) }).pipe(
      T.Http({ method: "GET", uri: "/-/package/{package}/dist-tags", code: 200 }),
    ),
  StringMap,
  [NotFound],
);

/** Point a dist-tag at a version. The body is the version as a JSON string. */
export const putDistTag: Op<{ package: string; tag: string; version: string }, unknown, NotFound> =
  op(
    "PutDistTag",
    () =>
      S.Struct({
        package: S.String.pipe(T.Label()),
        tag: S.String.pipe(T.Label()),
        version: S.String.pipe(T.HttpBody()),
      }).pipe(T.Http({ method: "PUT", uri: "/-/package/{package}/dist-tags/{tag}", code: 200 })),
    () => S.Unknown,
    [NotFound],
  );

/** Remove a dist-tag. The registry refuses to remove `latest`. */
export const deleteDistTag: Op<{ package: string; tag: string }, unknown, NotFound> = op(
  "DeleteDistTag",
  () =>
    S.Struct({
      package: S.String.pipe(T.Label()),
      tag: S.String.pipe(T.Label()),
    }).pipe(T.Http({ method: "DELETE", uri: "/-/package/{package}/dist-tags/{tag}", code: 200 })),
  () => S.Unknown,
  [NotFound],
);

//#endregion

//#region Users and packuments

export interface Maintainer {
  readonly name: string;
  readonly email?: string;
}

const MaintainerSchema = () => S.Struct({ name: S.String, email: S.optional(S.String) });

/** A user's public profile, as `npm owner add` reads it. */
export const getUser: Op<{ user: string }, Maintainer, NotFound> = op(
  "GetUser",
  () =>
    S.Struct({ user: S.String.pipe(T.Label()) }).pipe(
      T.Http({ method: "GET", uri: "/-/user/org.couchdb.user:{user}", code: 200 }),
    ),
  MaintainerSchema,
  [NotFound],
);

/** A version's manifest. Only `deprecated` is read; the rest is kept as is. */
export interface Manifest {
  deprecated?: string;
  readonly [key: string]: unknown;
}

/**
 * A packument, as read for a write. The fields this package reads are
 * checked; every other field is kept, since writes send the packument back.
 */
export interface Packument {
  readonly _id: string;
  readonly _rev: string;
  readonly maintainers?: ReadonlyArray<Maintainer & { readonly [key: string]: unknown }>;
  readonly versions?: { readonly [version: string]: Manifest };
  readonly [key: string]: unknown;
}

const Rest = S.Record(S.String, S.Unknown);

const PackumentSchema = () =>
  S.StructWithRest(
    S.Struct({
      _id: S.String,
      _rev: S.String,
      maintainers: S.optional(S.Array(S.StructWithRest(MaintainerSchema(), [Rest]))),
      versions: S.optional(
        S.Record(
          S.String,
          S.StructWithRest(S.Struct({ deprecated: S.optional(S.String) }), [Rest]),
        ),
      ),
    }),
    [Rest],
  );

/**
 * The full packument, uncached, as npm reads it before a write
 * (`?write=true`).
 */
export const getPackument: Op<{ package: string; write?: string }, Packument, NotFound> = op(
  "GetPackument",
  () =>
    S.Struct({
      package: S.String.pipe(T.Label()),
      write: S.optional(S.String).pipe(T.Query("write")),
    }).pipe(T.Http({ method: "GET", uri: "/{package}", code: 200 })),
  () => PackumentSchema().pipe(T.RawResponseRoot()),
  [NotFound],
);

/** Replace a packument (what `npm deprecate` does). */
export const putPackument: Op<{ package: string; body: Packument }, unknown, NotFound | Conflict> =
  op(
    "PutPackument",
    () =>
      S.Struct({
        package: S.String.pipe(T.Label()),
        body: PackumentSchema().pipe(T.HttpBody()),
      }).pipe(T.Http({ method: "PUT", uri: "/{package}", code: 200 })),
    () => S.Unknown,
    [NotFound, Conflict],
  );

/** Change a packument's maintainers at a revision (what `npm owner` does). */
export const putMaintainers: Op<
  {
    package: string;
    rev: string;
    body: { _id: string; _rev: string; maintainers: ReadonlyArray<Maintainer> };
  },
  unknown,
  NotFound | Conflict
> = op(
  "PutMaintainers",
  () =>
    S.Struct({
      package: S.String.pipe(T.Label()),
      rev: S.String.pipe(T.Label()),
      body: S.Struct({
        _id: S.String,
        _rev: S.String,
        maintainers: S.Array(MaintainerSchema()),
      }).pipe(T.HttpBody()),
    }).pipe(T.Http({ method: "PUT", uri: "/{package}/-rev/{rev}", code: 200 })),
  () => S.Unknown,
  [NotFound, Conflict],
);

/**
 * Read the packument for a write. Fails `NotFound` for an unknown package,
 * and `NpmParseError` for a body that is not a packument (no `_rev`, say):
 * distilled returns bodies unchecked by default, and a write built from one
 * would go to the wrong revision or drop fields.
 */
export const readPackument = (pkg: string) =>
  getPackument({ package: pkg, write: "true" }).pipe(
    Effect.provide(ResponseValidation.additionalProperties),
  );

/**
 * Run a read-modify-write of a packument again when another write got in
 * first: the registry answers `409 Conflict` to a stale `_rev`.
 */
export const retryOnConflict = <A, E, R>(self: Effect.Effect<A, E, R>) =>
  Effect.retry(self, { times: 3, while: (error: E) => P.isTagged(error, "Conflict") });

//#endregion
