# Public release checks

Use the [release workflow](../.github/workflows/public-release-regression.yml) on a same-repository release branch. Confirm the exact checkout and tree with Node 22 and the locked dependencies. A pull request tests its generated merge checkout. Keep decisions and their digest outside source control. Preserve the required release-regression check and original results. Release publication requires separate approval.

## Development branch

The API development branch is `release/v0.5.0`. The `[test:api-storage]` marker runs the three offline API browser walkthroughs and checks graphical persistence, editor switching, review boundaries and Verify isolation there. Adding `[warehouse-video]` records the controlled Chromium walkthrough with short pauses for the viewer. Public examples are excluded from dispatch. Pushes to this branch and `release/v0.4.0` run typecheck, build, unit tests and the six core smoke cases. Manual dispatch is available once the workflow exists on the default branch. Development CI cannot approve a release. Open a release PR only when ready to validate it.

## Deterministic developer checks

Run `npm run test:smoke` for six cases or build and run `npm run test:smoke:extended` for twenty. For a named pack, use a clean checkout, build once, run `npm run qa:inventory -- qa-audit/example` and `npm run qa:batch -- suites qa-audit/example`. Other focused selections include journeys, previews, flows, discovery and multipage. Choose a fresh output directory for each new attempt. Use `node scripts/qa-run-batch.mjs suites qa-audit/example qa-audit/example/suites recheck` for previous failures or replace `recheck` with `continue` for cases that never started. Interrupted attempts require separate review. Keep original outcomes alongside further evidence.

## Release checks

Unfiltered browser runs require a clean, approved release batch. Inventory listing and focused tests remain available. Public release checks bind the actual checkout, tree, tool versions, profile and case inventory to external maintainer approval. Changed candidates require renewed approval. A recovery run cannot certify a complete first pass.

### Source review

Review the public branch diff against main, including documents, workflow changes and unintended files. For a PR, fetch its generated merge ref and inspect the parents and tree. Use a clean checkout and `node scripts/qa-readiness.mjs --pin-only` with `QA_PROFILE=performance`. Keep the complete pin in the external record.

Use readiness schema version 2. Set `publicSha` and `publicTree` to the actual checkout and tree, including for local validation. The `publicSource` gate needs status `accepted` and evidence `https://github.com/leonard01/testlattice/commit/<publicSha>` after review. Keep all other [readiness gates](../scripts/qa-readiness.mjs), their evidence and the explicit operation-specific maintainer approval. Recompute the digest for each new candidate. Existing released versions retain their own procedures.

## Accepted reconciliation (instead of repeating a full regression)

The required `release-regression` check has two distinct acceptance paths: an explicitly approved full run, or an explicitly approved evidence-bound reconciliation. Recovery jobs remain diagnostic and deliberately red. Never describe reconciliation as a fresh full pass.

For reconciliation, use a completed original public release run with every mandatory case accounted for, zero retries, and no incomplete, skipped or ambiguous cases. Keep its original artifact available. Review the exact source diff and affected coverage; unchanged case identities and expected outcomes are mandatory. A changed inventory, incomplete baseline, missing evidence, or material change that cannot be bounded requires further validation rather than reconciliation. Retain artifacts before expiration.

1. Prepare a same-repository release PR. Record its actual generated merge checkout SHA and tree (not just the branch head), and generate its fresh pin with `node scripts/qa-readiness.mjs --pin-only` using Node 22 and the locked dependencies. Do not enable a full run implicitly.
2. The maintainer approves the exact checkout, all readiness gate dispositions, original artifact and reviewed impact selection. Set restricted repository variable `QA_RECOVERY_OPERATION=reconcile` for the PR, or choose reconciliation on a supported manual dispatch for candidate rehearsal. A dispatch alone does not satisfy a strict merge-check requirement.
3. Set `QA_READINESS_JSON` to the normal candidate-bound readiness record with `approval.fullRegression=false`, `approval.reconciliation=true`, exact `approval.commit`, maintainer and evidence link. Add `reconciliation` with this shape (illustrative placeholders, not approval):

```json
{
  "baseline": {
    "commit": "original tested commit SHA",
    "tree": "original tested tree SHA",
    "runId": "original run ID as a string",
    "attempt": "original attempt as a string",
    "artifactId": "original artifact ID as a string",
    "artifactSha256": "64-character archive digest without prefix",
    "inventory": "original inventory digest"
  },
  "changedPaths": ["exact paths from git diff --name-only originalSHA actualCheckoutSHA"],
  "impactIds": ["reviewed additional stable case IDs"],
  "impactReview": "Why these cases cover the exact changed paths; remaining risks and explicit acceptance"
}
```

4. Set `QA_APPROVAL_SHA256` to the SHA-256 hex digest of the exact UTF-8 JSON string. If a PR initially fails solely at preflight before test execution, confirm the failure location, then set `QA_PREFLIGHT_RETRY` to its exact run ID and next attempt separated by a colon, and rerun that job. Clear the retry variable after use. Do not use it to erase an executed failure.
5. The required job authenticates the original GitHub artifact and verifies its archive digest, original plan, complete case ledger, baseline tree, exact changed paths and unchanged identities. It rebuilds, runs units, capability checks and six-case smoke, then reruns all original non-passing cases plus the reviewed impact selection. A successful reconciliation requires all selected cases to pass without retries. It publishes separate reconciliation evidence, preserving the original failed run and explicitly labelling carried-forward passes. A new failure remains red; investigate and obtain a new candidate-bound decision as needed.
6. Check the actual required status and exact tested checkout before merging. Clear approval and operation variables when finished. Publication, merge and tag require separate authorisation.

Approval is a maintainer judgement on impact coverage, not an automated proof that every code change is harmless. The gate deliberately refuses interrupted baseline ledgers and inventory changes; those require a complete validated baseline or a separately designed process. No private hosted execution, branch-protection bypass or fabricated pass status.
