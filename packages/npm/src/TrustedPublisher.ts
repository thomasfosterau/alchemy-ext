import type { Credentials } from "@distilled.cloud/npm/Credentials";
import * as Trust from "@distilled.cloud/npm/trust";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import type * as HttpClient from "effect/http/HttpClient";
import { NpmOtp } from "./Otp.ts";
import type { Providers } from "./Providers.ts";

/** Publish from a GitHub Actions workflow. */
export interface GitHubPublisher {
  type: "github";
  /** Repository as `owner/repo`. */
  repository: string;
  /** Workflow file name in `.github/workflows`, e.g. `release.yml`. */
  workflow: string;
  /** GitHub environment the job must run in. */
  environment?: string;
}

/** Publish from a GitLab CI/CD pipeline. */
export interface GitLabPublisher {
  type: "gitlab";
  /** Project path as `group/project`. */
  projectPath: string;
  /** CI configuration file name, e.g. `.gitlab-ci.yml`. */
  ciConfigPath: string;
  /** GitLab environment the job must run in. */
  environment?: string;
}

/** Publish from a CircleCI pipeline. */
export interface CircleCIPublisher {
  type: "circleci";
  /** UUID of the CircleCI organization. */
  orgId: string;
  /** UUID of the CircleCI project. */
  projectId: string;
  /** UUID of the pipeline definition. */
  pipelineDefinitionId: string;
  /** Repository the job runs on, as `<vcs-provider>/<org>/<repo>`. */
  vcsOrigin: string;
  /** UUIDs of CircleCI contexts the job must use. */
  contextIds?: string[];
}

export type Publisher = GitHubPublisher | GitLabPublisher | CircleCIPublisher;

/** What the trusted publisher may do. */
export type TrustedPublisherPermission = "createPackage" | "createStagedPackage" | "manageDistTags";

export interface TrustedPublisherProps {
  /**
   * Package to trust the publisher for, e.g. `@acme/sdk`. It must already
   * exist on the registry. Changing it triggers a replacement.
   */
  package: string;
  /** The CI workflow allowed to publish. */
  publisher: Publisher;
  /**
   * What the publisher may do. `createStagedPackage` publishes to npm's
   * staging area for a maintainer to approve.
   *
   * @default ["createPackage"]
   */
  permissions?: TrustedPublisherPermission[];
}

export interface TrustedPublisherAttributes {
  /** UUID of the trusted publisher configuration. */
  id: string;
  /** Package the publisher is trusted for. */
  package: string;
  /** The CI workflow allowed to publish. */
  publisher: Publisher;
  /** What the publisher may do. */
  permissions: TrustedPublisherPermission[];
}

export type TrustedPublisher = Resource<
  "NPM.TrustedPublisher",
  TrustedPublisherProps,
  TrustedPublisherAttributes,
  never,
  Providers
>;

/** npm created the configuration but didn't return it. */
export class TrustedPublisherNotReturned extends Data.TaggedError("TrustedPublisherNotReturned")<{
  readonly package: string;
}> {
  override get message() {
    return `npm accepted the trusted publisher for ${this.package} but did not return it`;
  }
}

/**
 * A trusted publisher for an npm package: lets a CI workflow publish with
 * a short-lived OIDC token instead of a long-lived npm token.
 *
 * npm requires two-factor authentication for every trusted publisher call,
 * reads included, so deploying asks for a one-time password (or reads
 * `NPM_OTP`). To keep plans prompt-free, Alchemy doesn't read the
 * configuration back during refresh; it checks and converges it when the
 * resource is created or changed.
 * @see https://docs.npmjs.com/trusted-publishers
 *
 * ### GitHub Actions
 * **Example:** Publish from a release workflow
 * ```typescript
 * yield* NPM.TrustedPublisher("Sdk", {
 *   package: "@acme/sdk",
 *   publisher: {
 *     type: "github",
 *     repository: "acme/sdk",
 *     workflow: "release.yml",
 *     environment: "npm",
 *   },
 * });
 * ```
 *
 * **Example:** Lock the package down to trusted publishing
 * ```typescript
 * yield* NPM.TrustedPublisher("Sdk", {
 *   package: "@acme/sdk",
 *   publisher: { type: "github", repository: "acme/sdk", workflow: "release.yml" },
 * });
 * yield* NPM.PackageAccess("SdkAccess", {
 *   package: "@acme/sdk",
 *   requireTwoFactor: true,
 *   allowTokensToBypass: false,
 * });
 * ```
 *
 * ### GitLab CI/CD
 * **Example:** Publish from a GitLab pipeline
 * ```typescript
 * yield* NPM.TrustedPublisher("Sdk", {
 *   package: "@acme/sdk",
 *   publisher: { type: "gitlab", projectPath: "acme/sdk", ciConfigPath: ".gitlab-ci.yml" },
 * });
 * ```
 *
 * @resource
 * @product Trusted Publisher
 */
export const TrustedPublisher = Resource<TrustedPublisher>("NPM.TrustedPublisher");

const DEFAULT_PERMISSIONS: TrustedPublisherPermission[] = ["createPackage"];

/** The publisher in the registry's create shape. */
export const toConfig = (props: TrustedPublisherProps): Trust.OidcConfigsCreateItem => {
  const permissions = props.permissions ?? DEFAULT_PERMISSIONS;
  const publisher = props.publisher;
  switch (publisher.type) {
    case "github":
      return {
        type: "github",
        claims: {
          repository: publisher.repository,
          workflow_ref: { file: publisher.workflow },
          ...(publisher.environment ? { environment: publisher.environment } : {}),
        },
        permissions,
      };
    case "gitlab":
      return {
        type: "gitlab",
        claims: {
          project_path: publisher.projectPath,
          ci_config_ref_uri: { file: publisher.ciConfigPath },
          ...(publisher.environment ? { environment: publisher.environment } : {}),
        },
        permissions,
      };
    case "circleci":
      return {
        type: "circleci",
        claims: {
          oidc_circleci_com_org_id: publisher.orgId,
          oidc_circleci_com_project_id: publisher.projectId,
          oidc_circleci_com_pipeline_definition_id: publisher.pipelineDefinitionId,
          oidc_circleci_com_vcs_origin: publisher.vcsOrigin,
          ...(publisher.contextIds ? { oidc_circleci_com_context_ids: publisher.contextIds } : {}),
        },
        permissions,
      };
  }
};

const fileOf = (ref: string | { file?: string } | undefined) =>
  typeof ref === "string" ? ref.split("@")[0]?.split("/").pop() : ref?.file;

/** The registry's configuration as a {@link Publisher}. */
export const toPublisher = (config: Trust.OidcConfigsItem): Publisher => {
  switch (config.type) {
    case "github":
      return {
        type: "github",
        repository: config.claims.repository,
        workflow: fileOf(config.claims.workflow_ref) ?? "",
        ...(config.claims.environment ? { environment: config.claims.environment } : {}),
      };
    case "gitlab":
      return {
        type: "gitlab",
        projectPath: config.claims.project_path,
        ciConfigPath: fileOf(config.claims.ci_config_ref_uri) ?? "",
        ...(config.claims.environment ? { environment: config.claims.environment } : {}),
      };
    case "circleci":
      return {
        type: "circleci",
        orgId: config.claims.oidc_circleci_com_org_id,
        projectId: config.claims.oidc_circleci_com_project_id,
        pipelineDefinitionId: config.claims.oidc_circleci_com_pipeline_definition_id,
        vcsOrigin: config.claims.oidc_circleci_com_vcs_origin,
        ...(config.claims.oidc_circleci_com_context_ids
          ? { contextIds: config.claims.oidc_circleci_com_context_ids }
          : {}),
      };
  }
};

const canonical = (publisher: Publisher, permissions: readonly string[]) =>
  JSON.stringify({
    publisher: Object.fromEntries(
      Object.entries(publisher)
        .filter(([, value]) => value !== undefined)
        .map(([key, value]) => [
          key,
          Array.isArray(value)
            ? [...value].sort((a, b) => String(a).localeCompare(String(b)))
            : value,
        ])
        .sort(([a], [b]) => String(a).localeCompare(String(b))),
    ),
    permissions: [...permissions].sort(),
  });

const matches = (props: TrustedPublisherProps, config: Trust.OidcConfigsItem) =>
  canonical(props.publisher, props.permissions ?? DEFAULT_PERMISSIONS) ===
  canonical(toPublisher(config), config.permissions);

const toAttrs = (pkg: string, config: Trust.OidcConfigsItem): TrustedPublisherAttributes => ({
  id: config.id,
  package: pkg,
  publisher: toPublisher(config),
  permissions: [...config.permissions],
});

export const TrustedPublisherProvider = () =>
  Provider.effect(
    TrustedPublisher,
    Effect.gen(function* () {
      const context = yield* Effect.context<Credentials | HttpClient.HttpClient | NpmOtp>();
      const otp = yield* NpmOtp;

      return {
        stables: ["id", "package"],
        diff: Effect.fn(function* ({ news, output }) {
          if (!isResolved(news)) return undefined;
          if (output && news.package !== output.package) {
            return { action: "replace" } as const;
          }
          return undefined;
        }),
        // Every trusted publisher call needs a one-time password, reads
        // included. Refresh keeps what state says rather than prompting on
        // every plan; reconcile observes and converges.
        read: Effect.fn(function* ({ output }) {
          return output;
        }),
        reconcile: Effect.fn(function* ({ news, output }) {
          const pkg = news.package;
          const npmOtp = yield* otp.code(`configure trusted publishing for ${pkg}`);

          // Observe.
          const configs = yield* Trust.getTrustedPublishers({ package: pkg, npmOtp });

          // Already converged: the configuration in state, or an identical
          // one (a create whose state write was lost).
          const current = configs.find((config) => config.id === output?.id);
          if (current && matches(news, current)) return toAttrs(pkg, current);
          const identical = configs.find((config) => matches(news, config));
          if (identical) return toAttrs(pkg, identical);

          // Configurations can't be edited: drop ours, then create.
          if (current) {
            yield* Trust.deleteTrustedPublisher({
              package: pkg,
              config_uuid: current.id,
              npmOtp,
            }).pipe(Effect.catchTag("NotFound", () => Effect.void));
          }
          const created = yield* Trust.configureTrustedPublisher({
            package: pkg,
            npmOtp,
            body: [toConfig(news)],
          });
          const config =
            created.find((item) => matches(news, item)) ??
            (yield* Trust.getTrustedPublishers({ package: pkg, npmOtp })).find((item) =>
              matches(news, item),
            );
          if (!config) return yield* new TrustedPublisherNotReturned({ package: pkg });
          return toAttrs(pkg, config);
        }, Effect.provideContext(context)),
        delete: Effect.fn(function* ({ output }) {
          const npmOtp = yield* otp.code(`remove trusted publishing for ${output.package}`);
          yield* Trust.deleteTrustedPublisher({
            package: output.package,
            config_uuid: output.id,
            npmOtp,
          }).pipe(Effect.catchTag("NotFound", () => Effect.void));
        }, Effect.provideContext(context)),
      };
    }),
  );
