# AGENTS.md

Read [README.md](README.md) first; this file adds only what is specific to agents.

## The repository

- Community [Alchemy](https://alchemy.run) providers (`packages/*`), incubated here before they are proposed upstream. Each package keeps upstream Alchemy's build script (`tsc -b`) and has no Vite+ dependency. Vite+ lives only at the root (`vite.config.ts`), and so do the test runner and the stricter lint rules.
- `vp run ci` runs everything CI runs, in order: `vp check --deny-warnings`, `vp run -r build`, then `scripts/test-packages.mjs`, which runs the offline suites and fails a package that passes no test.
- The tests run on Node with `vp test` (Vitest), through upstream's `@alchemy.run/test/Vitest` adapter; `expect` and `it` come from `@effect/vitest`. Nothing here needs Bun. Upstream runs its own suites with `alchemy-test` on Bun, so a package that moves there swaps those imports for `@alchemy.run/test/Alchemy` and `@alchemy.run/test`, and brings its own copy of `test/serve.ts`.
- `vite-plus`, `vite` and `vitest` in the catalog move together: `vite` is the matching `vite-plus-core`, and `vitest` the exact version `vite-plus` bundles.
- Each package has an offline suite (`test/Offline.test.ts`, a stand-in API in process) and a live suite that deploys real resources and skips without the credentials it documents (`packages/doppler`, `packages/github` and `packages/planetscale` have no live suite yet). CI has none, so only the offline suites run there: a change to a provider's API calls needs an offline case. Offline suites provide their stand-in `Credentials` as a layer (never `process.env`), so they run whatever credentials are exported.
- `infra/alchemy.run.ts` manages this repository's own npm publishing (trusted publishers, 2FA-only access, team access). Deploying it touches the real npm registry: the owner runs it. `infra/github.run.ts` does the same for the repository's GitHub settings.

## Process

- You may open pull requests in this repository. Use the GitHub MCP tools or `gh`, whichever is available, and write only to `thomasfosterau/alchemy-ext`. Never file issues in the upstream `alchemy-run/alchemy` repository.
- Out-of-scope work you notice: file an issue here and move on.
- A change to a published package's behaviour or its `.d.ts` needs a changeset (`vp exec changeset`); docs-, CI- and tooling-only changes need none. Never version or publish by hand: the Release workflow opens the `chore: version packages` pull request and the owner merges it ([README.md](README.md#releases)).
- Fix lint findings in code. A rule is turned off only in `vite.config.ts`, with its reason.
- Say in the PR body which gates couldn't run (the live suites, without credentials).

## Git hooks

- **`VP_GIT_HOOKS=0` is the recommended way to skip Git hooks.** Use it only when a hook fails for a reason unrelated to the changes being made or committed, such as a sandbox or tooling failure. If a hook fails because of those changes, fix the changes and rerun the hook instead of skipping it.

## Tests

Follow the shared [testing policy](https://github.com/thomasfosterau/create/blob/trunk/docs/testing.md): lints and type checks first; unit tests only for what they can't check, and never trivial; integration tests with mocked collaborators before end-to-end tests. Say in the PR which level a new test belongs to.

## Pull requests

- **Write the PR body with the `pr` skill** from Matt Pocock's skills (`mattpocock-skills:pr`), filling in the repository's pull request template where there is one.
- **Size PRs by judgment, not rules.** Fewer PRs are better: each one costs a CI run and can conflict with others, so don't slice a change into many small PRs. But don't hold back work that's ready to merge while a small remaining piece is finished: open it, and follow up. Keep each PR reviewable.
- **Resolve merge conflicts before you hand a PR over.** Rebase onto `origin/trunk` and push; a PR that conflicts with `trunk` isn't finished.
- **Mark the PR ready for review before CI runs.** As soon as the initial implementation is pushed, undraft the PR — do not wait for CI to finish, for reviews, or for the owner to do it.
- **Watch the PR through to merge.** Monitor CI runs and review activity without being prompted. Fix CI failures, resolve merge conflicts, and address review findings yourself. The task is not done until the PR is merged or explicitly closed; do not stop at "opened a draft and waited."
- **Identify yourself as an agent.** End every PR body and issue you open with a footer line: `— Opened by <agent name> (AI agent)`.
