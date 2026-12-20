# API Testing · independent review checklist

Use Node 22 in a clean checkout of the candidate. Run `npm ci --include=dev`, `npx playwright install chromium`, then `npm start`. Open [TestLattice](http://127.0.0.1:3100/) and click **API Testing**. A new tab opens [the API workspace](http://127.0.0.1:3100/api-testing). Use the server's printed port if different. No external target or account is needed.

## A · Controlled baseline

1. Click **Import warehouse demo**. Check the loopback base, version 1.0, six eligible operations, and inspect the parameters. Select **Clear**, then **Select eligible**. Complete should disable individual strategies.
2. Leave **Complete**, limit 1000, seed 27, high variance and pairwise combinations. Click **Generate tests**. Expect 1,000 distinct cases, 456 documented and 544 needing review. Expand **Generation coverage & omissions**. Inspect the gaps including 732 of 958 sampled pairs.
3. Check the bundled [contract](../../tests/fixtures/api/generation.yaml) against the [fixture validation rules](../../demo/warehouse.mjs). The fixture rejects invalid shipment submissions with 422 and the other invalid inputs with 400. These decisions apply only to this example.
4. Choose **POST /shipments** in **Suggested group**, enter 422, then **Preview changes**. Check 91 proposed changes. Cancel once and verify unchanged totals. Preview again and **Apply expectations**. Choose **All unresolved**, enter 400, preview 453 changes and apply. Verify zero pending. Reload and check that the decisions remain.
5. Click **Review approval** and verify 1,000 eligible tests and 1,000 requests. Click **Approve 1000 tests**. Confirm the loopback target and limits. Leave **Baseline · normal validation** selected. Authorise the count and POST separately, then **Run approved tests**. Check live counts. Expect 1,000 passes. Record the run ID and revision, then **Export JSON**.

## B · Synthetic faults on the same approval

1. Click **Run again**, select **Synthetic defects · controlled demo**, check the two permissions again and run. Expect 847 passes and 153 failing cases. Compare generated, approved, executed and passed coverage.
2. Under **Failure groups**, click **View cases**, then **Inspect**. Compare request, rationale, decision source, expected check, observed status or body, timing and redacted evidence. A common mismatch does not prove a shared cause. The synthetic changed reservation ID needs a specific value check beyond schema validity.
3. Close details, pick a failure, click **Rerun selected failures**, confirm the subset and choose synthetic defects again. Authorise the displayed request and POST if applicable. Verify the selected failure reproduces.
4. Find the original baseline in **History**, open it, start a fresh baseline run and click **Cancel execution** during progress. Check that outstanding work is accounted for. Reopen the saved suite, filter **Expectation** by bulk, open a case and **Edit step**. Enter 409 as the individual override and **Save revision**. After reload, use **History** to verify the original baseline still shows 1,000 passes and its original revision.

## Additional checks

- On a separate 100-case draft, add competing 400 and 422 rules for the same cases. Check that the preview blocks conflicting changes. Cancel, clear rules and make one proposal. Exclude a case. Verify protected cases, apply and undo.
- Switch theme. Open the controlled API and choose **Request builder → Start from → GET /inventory**. Save, authorise one observation and **Send once**. Add the observed 200 status, then **Create test**. Inspect the human confirmation and source.
- Use the capacity fixture in [the browser check](../../scripts/demo-api-workspace.mjs) for the separate 5,000-case run. Check only 25 rows load per page. Never execute that synthetic specification against an external service.

Report the commit, browser, viewport, theme, step, observed counts, revision, run ID and redacted screenshot for discrepancies. Retain the original run. Do not include credentials or private documents.
