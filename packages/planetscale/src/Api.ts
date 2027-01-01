// PlanetScale's OIDC trust operations, on distilled's own runtime until
// `@distilled.cloud/planetscale` has them. The wire shapes follow
// `planetscale-go`'s `oidc_trusts.go`.

import * as API from "@distilled.cloud/core/api";
import { Forbidden, NotFound, UnprocessableEntity } from "@distilled.cloud/planetscale/Operations";
import { PlanetScaleProtocol } from "@distilled.cloud/planetscale/Protocol";
import * as Retry from "@distilled.cloud/planetscale/Retry";
import * as T from "@distilled.cloud/planetscale/Traits";
import * as Schema from "effect/Schema";

const TrustCondition = Schema.Struct({
  claim: Schema.String,
  value: Schema.String,
});

const TrustAccessInput = Schema.Struct({
  access: Schema.String,
  database: Schema.optional(Schema.String),
});

/** A trust as PlanetScale returns it. */
const OidcTrustRecord = Schema.Struct({
  id: Schema.String,
  display_name: Schema.String,
  provider: Schema.String,
  audience: Schema.optional(Schema.String),
  max_ttl_seconds: Schema.Finite,
  conditions: Schema.optional(Schema.Array(TrustCondition)),
  accesses: Schema.optional(
    Schema.Array(
      Schema.Struct({
        access: Schema.String,
        resource_name: Schema.optional(Schema.String),
        resource_type: Schema.optional(Schema.String),
      }),
    ),
  ),
});
export type OidcTrustRecord = typeof OidcTrustRecord.Type;

const errors = [Forbidden, NotFound, UnprocessableEntity] as const;

const organization = Schema.String.pipe(T.Label());
const id = Schema.String.pipe(T.Label());
const writable = {
  display_name: Schema.String,
  max_ttl_seconds: Schema.Finite,
  conditions: Schema.Array(TrustCondition),
  accesses: Schema.Array(TrustAccessInput),
};

const operation = <I extends Schema.Top, O extends Schema.Top>(span: string, input: I, output: O) =>
  API.make(() => ({
    input,
    output,
    errors,
    protocol: PlanetScaleProtocol,
    retry: Retry.Retry,
    span,
  }));

/** Lists one page of the organization's OIDC trusts. */
export const listOidcTrusts = operation(
  "ListOidcTrusts",
  Schema.Struct({
    organization,
    // `Number`, not `Finite`: a check would take the annotation, and lose it.
    page: Schema.optional(Schema.Number.pipe(T.Query())),
  }).pipe(T.Http({ method: "GET", uri: "/organizations/{organization}/oidc-trusts", code: 200 })),
  Schema.Struct({
    data: Schema.Array(OidcTrustRecord),
    next_page: Schema.optional(Schema.NullOr(Schema.Finite)),
  }),
);

/** Reads one OIDC trust. */
export const getOidcTrust = operation(
  "GetOidcTrust",
  Schema.Struct({ organization, id }).pipe(
    T.Http({ method: "GET", uri: "/organizations/{organization}/oidc-trusts/{id}", code: 200 }),
  ),
  OidcTrustRecord,
);

/** Creates an OIDC trust. */
export const createOidcTrust = operation(
  "CreateOidcTrust",
  Schema.Struct({ organization, provider: Schema.String, ...writable }).pipe(
    T.Http({ method: "POST", uri: "/organizations/{organization}/oidc-trusts", code: 200 }),
  ),
  OidcTrustRecord,
);

/** Replaces a trust's name, lifetime, conditions and accesses. */
export const updateOidcTrust = operation(
  "UpdateOidcTrust",
  Schema.Struct({ organization, id, ...writable }).pipe(
    T.Http({ method: "PATCH", uri: "/organizations/{organization}/oidc-trusts/{id}", code: 200 }),
  ),
  OidcTrustRecord,
);

/** Deletes an OIDC trust. */
export const deleteOidcTrust = operation(
  "DeleteOidcTrust",
  Schema.Struct({ organization, id }).pipe(
    T.Http({ method: "DELETE", uri: "/organizations/{organization}/oidc-trusts/{id}", code: 204 }),
  ),
  Schema.Void,
);
