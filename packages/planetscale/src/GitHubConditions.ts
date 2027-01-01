import type { TrustCondition } from "./Plan.ts";

export interface GitHubEnvironmentConditionsInput {
  readonly repositoryId: number;
  readonly repositoryOwnerId: number;
  /** The GitHub Environment a job must run in. */
  readonly environment: string;
  /**
   * The `job_workflow_ref` values to require, such as
   * `acme/api/.github/workflows/deploy.yml@refs/heads/main`. PlanetScale
   * matches a value exactly, so a pattern like `refs/pull/*` can't be
   * expressed. It doesn't document how several values for one claim combine:
   * test a trust that lists more than one.
   */
  readonly jobWorkflowRefs?: ReadonlyArray<string> | undefined;
}

/**
 * The conditions that admit only jobs of one repository's GitHub Environment.
 * They use ids, not names, so a rename or transfer can't satisfy them.
 */
export const githubEnvironmentConditions = (
  input: GitHubEnvironmentConditionsInput,
): ReadonlyArray<TrustCondition> => [
  { claim: "repository_id", value: String(input.repositoryId) },
  { claim: "repository_owner_id", value: String(input.repositoryOwnerId) },
  { claim: "environment", value: input.environment },
  ...(input.jobWorkflowRefs ?? []).map((value) => ({ claim: "job_workflow_ref", value })),
];
