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
import * as S from "@distilled.cloud/core/schema-lite";
import { NpmServiceErrors } from "@distilled.cloud/npm/Errors";
import { NpmProtocol, type NpmOpContext, type NpmOpError } from "@distilled.cloud/npm/Protocol";
import * as Retry from "@distilled.cloud/npm/Retry";
import * as T from "@distilled.cloud/npm/Traits";
import * as Effect from "effect/Effect";

const TELEMETRY = {
  system: "npm-api",
  responseHeaders: [],
  prefix: "Npm",
  service: "Registry",
  labels: "npm",
  propagate: "w3c",
} as const;

type Op<I, O> = API.OperationMethod<I, O, NpmOpError, NpmOpContext>;

const op = <I, O>(span: string, input: () => unknown, output: () => unknown): Op<I, O> =>
  API.make(() => ({
    input: S.suspend(input) as any,
    output: S.suspend(output) as any,
    errors: [],
    serviceErrors: NpmServiceErrors,
    protocol: NpmProtocol,
    retry: Retry.Retry,
    telemetry: TELEMETRY,
    span,
  })) as any;

const Empty = () => S.Struct({});
const StringList = () => S.Array(S.String).pipe(T.RawResponseRoot());
const StringMap = () => S.Record(S.String, S.String).pipe(T.RawResponseRoot());
const Json = () => S.Record(S.String, S.Unknown).pipe(T.RawResponseRoot());

//#region Teams

export interface TeamRef {
  orgName: string;
  teamName: string;
}

/** Delete a team. */
export const deleteTeam: Op<TeamRef, {}> = op(
  "DeleteTeam",
  () =>
    S.Struct({
      orgName: S.String.pipe(T.Label()),
      teamName: S.String.pipe(T.Label()),
    }).pipe(T.Http({ method: "DELETE", uri: "/-/team/{orgName}/{teamName}", code: 200 })),
  Empty,
);

/** Usernames of a team's members. */
export const listTeamMembers: Op<TeamRef, ReadonlyArray<string>> = op(
  "ListTeamMembers",
  () =>
    S.Struct({
      orgName: S.String.pipe(T.Label()),
      teamName: S.String.pipe(T.Label()),
    }).pipe(T.Http({ method: "GET", uri: "/-/team/{orgName}/{teamName}/user", code: 200 })),
  StringList,
);

/** Add an organization member to a team. */
export const addTeamMember: Op<TeamRef & { user: string }, {}> = op(
  "AddTeamMember",
  () =>
    S.Struct({
      orgName: S.String.pipe(T.Label()),
      teamName: S.String.pipe(T.Label()),
      user: S.String,
    }).pipe(T.Http({ method: "PUT", uri: "/-/team/{orgName}/{teamName}/user", code: 200 })),
  Empty,
);

/** Remove a user from a team. */
export const removeTeamMember: Op<TeamRef & { user: string }, {}> = op(
  "RemoveTeamMember",
  () =>
    S.Struct({
      orgName: S.String.pipe(T.Label()),
      teamName: S.String.pipe(T.Label()),
      user: S.String,
    }).pipe(T.Http({ method: "DELETE", uri: "/-/team/{orgName}/{teamName}/user", code: 200 })),
  Empty,
);

//#endregion

//#region Dist-tags

/** A package's dist-tags, tag to version. */
export const getDistTags: Op<{ package: string }, Record<string, string>> = op(
  "GetDistTags",
  () =>
    S.Struct({ package: S.String.pipe(T.Label()) }).pipe(
      T.Http({ method: "GET", uri: "/-/package/{package}/dist-tags", code: 200 }),
    ),
  StringMap,
);

/** Point a dist-tag at a version. The body is the version as a JSON string. */
export const putDistTag: Op<{ package: string; tag: string; version: string }, unknown> = op(
  "PutDistTag",
  () =>
    S.Struct({
      package: S.String.pipe(T.Label()),
      tag: S.String.pipe(T.Label()),
      version: S.String.pipe(T.HttpBody()),
    }).pipe(T.Http({ method: "PUT", uri: "/-/package/{package}/dist-tags/{tag}", code: 200 })),
  () => S.Unknown,
);

/** Remove a dist-tag. The registry refuses to remove `latest`. */
export const deleteDistTag: Op<{ package: string; tag: string }, unknown> = op(
  "DeleteDistTag",
  () =>
    S.Struct({
      package: S.String.pipe(T.Label()),
      tag: S.String.pipe(T.Label()),
    }).pipe(T.Http({ method: "DELETE", uri: "/-/package/{package}/dist-tags/{tag}", code: 200 })),
  () => S.Unknown,
);

//#endregion

//#region Users and packuments

export interface Maintainer {
  name: string;
  email?: string;
}

/** A user's public profile, as `npm owner add` reads it. */
export const getUser: Op<{ user: string }, Maintainer> = op(
  "GetUser",
  () =>
    S.Struct({ user: S.String.pipe(T.Label()) }).pipe(
      T.Http({ method: "GET", uri: "/-/user/org.couchdb.user:{user}", code: 200 }),
    ),
  () => S.Struct({ name: S.String, email: S.optional(S.String) }),
);

export interface Packument {
  _id: string;
  _rev: string;
  maintainers?: Maintainer[];
  versions?: Record<string, { deprecated?: string; [key: string]: unknown }>;
  [key: string]: unknown;
}

/**
 * The full packument, uncached, as npm reads it before a write
 * (`?write=true`).
 */
export const getPackument: Op<{ package: string; write?: string }, Packument> = op(
  "GetPackument",
  () =>
    S.Struct({
      package: S.String.pipe(T.Label()),
      write: S.optional(S.String).pipe(T.Query("write")),
    }).pipe(T.Http({ method: "GET", uri: "/{package}", code: 200 })),
  Json,
);

/** Replace a packument (what `npm deprecate` does). */
export const putPackument: Op<{ package: string; body: Packument }, unknown> = op(
  "PutPackument",
  () =>
    S.Struct({
      package: S.String.pipe(T.Label()),
      body: S.Record(S.String, S.Unknown).pipe(T.HttpBody()),
    }).pipe(T.Http({ method: "PUT", uri: "/{package}", code: 200 })),
  () => S.Unknown,
);

/** Change a packument's maintainers at a revision (what `npm owner` does). */
export const putMaintainers: Op<
  { package: string; rev: string; body: { _id: string; _rev: string; maintainers: Maintainer[] } },
  unknown
> = op(
  "PutMaintainers",
  () =>
    S.Struct({
      package: S.String.pipe(T.Label()),
      rev: S.String.pipe(T.Label()),
      body: S.Record(S.String, S.Unknown).pipe(T.HttpBody()),
    }).pipe(T.Http({ method: "PUT", uri: "/{package}/-rev/{rev}", code: 200 })),
  () => S.Unknown,
);

/** Read the packument for a write. Fails `NotFound` for an unknown package. */
export const readPackument = (pkg: string) => getPackument({ package: pkg, write: "true" });

/**
 * Run a read-modify-write of a packument again when another write got in
 * first: the registry answers `409 Conflict` to a stale `_rev`.
 */
export const retryOnConflict = <A, E extends { readonly _tag: string }, R>(
  self: Effect.Effect<A, E, R>,
) => Effect.retry(self, { times: 3, while: (error: E) => error._tag === "Conflict" });

//#endregion
