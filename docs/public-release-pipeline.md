# Public release candidate workflow

1. Test the principal private development branch in Codex. Record its commit, commands, counts and failures. Obtain approval to disclose the selected source.
2. Export the reviewed file inventory onto `release/v0.3.9`. Check the manifest, redactions, docs, screenshots and links. Record the private SHA, export comparison and public head in the PR template.
3. Once hosted validation is authorized, open a PR from this repository's candidate branch into `main`. Opening, reopening or updating the PR tests the prospective merge. Draft PRs count. Pushing the candidate before opening the PR consumes no run. A newer revision cancels the older run. Changing draft status alone consumes no run.
4. Inspect the `release-regression` job, recorded checkout SHA and JUnit/Playwright reports. The job validates the source branch, installs locked dependencies on Node 22, type-checks, builds, runs units, checks both capability fixtures, verifies browser inventory and runs smoke and full Chromium regression. TypeScript is the project's static check. The fixtures and providers are deterministic.
5. Investigate the first failed command and its evidence. Fix in private, repeat focused tests and update the same candidate branch and manifest. Verify the new head and checkout SHA. After an infrastructure-only failure, rerun the failed job on the same revision when authorized.
6. Public main requires a PR and an up-to-date `release-regression` check. If main advances, incorporate it and retest the merge result. After independent acceptance, documentation review and explicit maintainer approval, merge, compare the resulting tree with the tested checkout and tag the merged commit. Record the private SHA, tag SHA, PR and run URL together.

For an approved local reproduction, use Node 22, run `npm ci`, `npx playwright install chromium` and the test commands in the [gate workflow](../.github/workflows/public-release-regression.yml) in order. During routine development build and run a relevant spec, for example `npm test -- tests/discovery.spec.ts`.

Inspect results in the repository's Actions tab. Check account **Settings → Billing and licensing → Usage** for metered usage and budgets. The gate uses a standard public Ubuntu runner. Storage allowances are separate. [GitHub Actions billing](https://docs.github.com/en/billing/concepts/product-billing/github-actions)

## Focused QA benchmark

The experimental QA workflow runs on the public `qa/regression-improvements` branch. It installs locked dependencies, audits the test sources, typechecks, builds once and installs Chromium. Playwright inventories the suite before executing the existing smoke cases and the multi-page Discovery spec in separate processes. The job keeps both groups' evidence even if one group fails.

Download the workflow artifact for the inventories, static audit, per-run environment, JUnit, HTML report and retained failure evidence. Each group records its selected cases in `plan.json`, appends progress in `events.ndjson` and writes `summary.json` on process exit. The summary includes failed first attempts, unfinished cases and the shared demo fixture's health transitions. The reporter measures Playwright hooks and named stages in the multi-page test. Smoke retains its existing screenshot and application-report behavior.

Use the recorded case inventory and the same clean checkout to continue only cases that never started. Build that checkout first if the build is unavailable. Use the previous batch directory as the last argument.

```bash
node scripts/qa-run-batch.mjs --reconcile qa-audit/multipage
node scripts/qa-run-batch.mjs multipage qa-audit qa-audit/multipage
```

Continuation preflights the selection against Playwright and writes its own evidence directory. The earlier failures and interrupted attempts remain available for targeted diagnosis. Review candidates and representative lifecycle mappings live in the [Discovery coverage register](../tests/discovery-lifecycle-coverage.json).
