import * as Repos from "@distilled.cloud/github/repos";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import type { SettingsProviders } from "./Providers.ts";
import { flipsFor, settingLifecycle } from "./Settings.ts";

export interface SecuritySettingsProps {
  readonly owner: string;
  readonly repository: string;
  /** Dependabot alerts. Left out, not managed. */
  readonly vulnerabilityAlerts?: boolean | undefined;
  /** Dependabot security updates, which need alerts. Left out, not managed. */
  readonly automatedSecurityFixes?: boolean | undefined;
  /** Secret scanning. Left out, not managed. */
  readonly secretScanning?: boolean | undefined;
  /** Secret scanning push protection, which needs secret scanning. Left out, not managed. */
  readonly secretScanningPushProtection?: boolean | undefined;
  /** Private vulnerability reporting. Left out, not managed. */
  readonly privateVulnerabilityReporting?: boolean | undefined;
  /** Immutable releases: a published release's tag and assets can't change. Left out, not managed. */
  readonly immutableReleases?: boolean | undefined;
}

export interface SecuritySettingsAttributes {
  readonly owner: string;
  readonly repository: string;
  readonly vulnerabilityAlerts: boolean;
  readonly automatedSecurityFixes: boolean;
  readonly secretScanning: boolean;
  readonly secretScanningPushProtection: boolean;
  readonly privateVulnerabilityReporting: boolean;
  readonly immutableReleases: boolean;
}

/**
 * A repository's security settings: Dependabot alerts and security updates,
 * secret scanning and its push protection, private vulnerability reporting
 * and immutable releases. It is a setting, not an object: declaring it takes
 * over whatever is set, a toggle left out is not managed, and destroying it
 * leaves the repository as it is.
 *
 * @resource
 *
 * @section Setting security features
 * @example A public repository that publishes releases
 * ```typescript
 * const security = yield* GitHub.SecuritySettings("Security", {
 *   owner: "acme",
 *   repository: "api",
 *   vulnerabilityAlerts: true,
 *   secretScanning: true,
 *   secretScanningPushProtection: true,
 *   privateVulnerabilityReporting: true,
 *   immutableReleases: true,
 * });
 * ```
 */
export interface SecuritySettings extends Resource<
  "GitHub.SecuritySettings",
  SecuritySettingsProps,
  SecuritySettingsAttributes,
  never,
  SettingsProviders
> {}
export const SecuritySettings = Resource<SecuritySettings>("GitHub.SecuritySettings");

// Each toggle that needs another comes after it: flipsFor orders by this list.
const KEYS = [
  "vulnerabilityAlerts",
  "automatedSecurityFixes",
  "secretScanning",
  "secretScanningPushProtection",
  "privateVulnerabilityReporting",
  "immutableReleases",
] as const;

const observe = Effect.fn(function* (owner: string, repo: string) {
  // 204 when alerts are on, 404 when off.
  const vulnerabilityAlerts = yield* Repos.checkVulnerabilityAlerts({ owner, repo }).pipe(
    Effect.as(true),
    Effect.catchTag("NotFound", () => Effect.succeed(false)),
  );
  const fixes = yield* Repos.checkAutomatedSecurityFixes2({ owner, repo }).pipe(
    Effect.catchTag("NotFound", () => Effect.succeed({ enabled: false, paused: false })),
  );
  const reporting = yield* Repos.checkPrivateVulnerabilityReporting({ owner, repo }).pipe(
    Effect.catchTag("NotFound", () => Effect.succeed({ enabled: false })),
  );
  const immutable = yield* Repos.checkImmutableReleases2({ owner, repo }).pipe(
    Effect.catchTag("NotFound", () => Effect.succeed({ enabled: false })),
  );
  const analysis = (yield* Repos.get({ owner, repo })).security_and_analysis;
  return {
    owner,
    repository: repo,
    vulnerabilityAlerts,
    automatedSecurityFixes: fixes.enabled,
    secretScanning: analysis?.secret_scanning?.status === "enabled",
    secretScanningPushProtection: analysis?.secret_scanning_push_protection?.status === "enabled",
    privateVulnerabilityReporting: reporting.enabled,
    immutableReleases: immutable.enabled,
  } satisfies SecuritySettingsAttributes;
});

const analysis =
  (
    feature: "secret_scanning" | "secret_scanning_push_protection",
    status: "enabled" | "disabled",
  ) =>
  (scope: { readonly owner: string; readonly repo: string }) =>
    Repos.update({ ...scope, security_and_analysis: { [feature]: { status } } });

const toggles = {
  vulnerabilityAlerts: {
    on: Repos.enableVulnerabilityAlerts,
    off: Repos.disableVulnerabilityAlerts,
  },
  automatedSecurityFixes: {
    on: Repos.enableAutomatedSecurityFixes,
    off: Repos.disableAutomatedSecurityFixes,
  },
  secretScanning: {
    on: analysis("secret_scanning", "enabled"),
    off: analysis("secret_scanning", "disabled"),
  },
  secretScanningPushProtection: {
    on: analysis("secret_scanning_push_protection", "enabled"),
    off: analysis("secret_scanning_push_protection", "disabled"),
  },
  privateVulnerabilityReporting: {
    on: Repos.enablePrivateVulnerabilityReporting,
    off: Repos.disablePrivateVulnerabilityReporting,
  },
  immutableReleases: {
    on: Repos.enableImmutableReleases,
    off: Repos.disableImmutableReleases,
  },
} as const;

export const SecuritySettingsProvider = () =>
  Provider.succeed(SecuritySettings, {
    ...settingLifecycle(observe),
    reconcile: Effect.fn(function* ({ news }) {
      const scope = { owner: news.owner, repo: news.repository };
      const live = yield* observe(news.owner, news.repository);
      yield* Effect.forEach(
        flipsFor(news, live, KEYS),
        ({ key, enabled }) => (enabled ? toggles[key].on(scope) : toggles[key].off(scope)),
        { concurrency: 1, discard: true },
      );
      return yield* observe(news.owner, news.repository);
    }),
  });
