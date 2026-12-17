# Public release checks

Use the [release workflow](../.github/workflows/public-release-regression.yml) on a same-repository release branch. Confirm the exact checkout and tree with Node 22 and the locked dependencies. A pull request tests its generated merge checkout. Keep decisions and their digest outside source control. Preserve the required release-regression check and original results. Release publication requires separate approval.

## Deterministic developer checks

Run `npm run test:smoke` for six cases or build and run `npm run test:smoke:extended` for twenty. For a named pack, use a clean checkout, build once, run `npm run qa:inventory -- qa-audit/example` and `npm run qa:batch -- suites qa-audit/example`. Other focused selections include journeys, previews, flows, discovery and multipage. Choose a fresh output directory for each new attempt. Use `node scripts/qa-run-batch.mjs suites qa-audit/example qa-audit/example/suites recheck` for previous failures or replace `recheck` with `continue` for cases that never started. Interrupted attempts require separate review. Keep original outcomes alongside further evidence.

## Release checks

Unfiltered browser runs require a clean, approved release batch. Inventory listing and focused tests remain available. Public release checks bind the actual checkout, tree, tool versions, profile and case inventory to external maintainer approval. Changed candidates require renewed approval. A recovery run cannot certify a complete first pass.
