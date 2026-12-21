# API preview · independent offline retest

Use Node 22 and a fresh isolated checkout of the candidate. Keep `TESTLATTICE_FAKEREST` and `TESTLATTICE_PETSTORE_READ` unset. Run `npm ci --include=dev`, `npx playwright install chromium` and `npm start`. Open [API Testing](http://127.0.0.1:3100/api-testing), substituting the printed port. Use synthetic data. Preserve existing stores.

## Approved URL choices and field groups

1. Leave all public execution switches unset. Under **API Testing**, check **Import from an authorised HTTPS URL**. Open **Specification URL**. Confirm Petstore v2 and v3, Fake REST API, DummyJSON, HTTPBin and Expand Testing appear without typing. Switch choices and verify the URL matches the chosen service. No import should occur. Uncheck the box.
2. Follow the file import and generation steps below with manual review of unmapped errors. In **Why cases need review**, choose the unmapped violations. Filter by a POST endpoint containing multiple fields, such as `/store/order`. Open **Configure tests**. Look for a multi-field group with the same violation type. Compare **Included fields** with the individual field options. The main group count should be the sum of its parts. Whole-body violations and other endpoints stay separate.
3. Select a field-specific option, enter 422 and choose **Preview changes**. Check the scope, then cancel. Repeat for the combined group. Check the additional IDs and any remaining blockers. Cancel before applying. No status, approval or execution should have been saved.
4. If a count differs, report the specification digest, generation settings, filters, group label and expected and actual counts. Do not include confidential data.

## Original Petstore file · design only

1. Choose **Specification file** and select `examples/api-specifications/public/petstore-v3.json`. Under **Override base URL** enter `https://petstore3.swagger.io/api/v3`. Select **Import specification**. Match the [digest](../../examples/api-specifications/public/README.md) and verify external execution is disabled. Do not observe or run Petstore.
2. Keep all supported operations selected. Choose **Complete**, 1,000, seed 27, high variance and pairwise combinations. For the manual comparison set **Invalid request without a mapped error → Manual review** and **Unsupported response constraints → Require complete support**. On first use confirm these choices in the **Generate tests** dialog. Otherwise edit **Expectation policies**, then generate. Record counts before editing. Check **Why cases need review**. A case can have several reasons. Inspect **Generation coverage & omissions**.
3. Filter **Endpoint** and open a happy case through **Review**. GET `/pet/{petId}` retains documented 200 and schema checks, with an execution restriction and a resource blocker. GET `/user/login` omits a protected parameter. GET `/store/order/{orderId}` needs evidence of the record. Leave the confirmation unchecked. GET `/user/logout` can be ready for approval even though public execution is forbidden.
4. Filter `/store/order`. Choose a POST with an unmapped violation. Under **Configure step 1** enter 422 and **Save revision**. Choose one **POST /store/order · Unmapped violation** subgroup by field and constraint under **Suggested group**, enter 400, **Preview changes** and **Apply expectations**. These are illustrative design decisions only. Check the individual 422 survived, other cases retain their blockers and no requests or approvals were created.

## Local item and History

1. Select **APIs → Import item demo → Request builder**. Choose GET `/items/{id}` with numeric ID 17 and **Save request**. Select POST `/items`, enter `{"name":"sample"}`, save, choose **Create**, expect 201 and expand **Verify with a saved GET**. Select the saved GET, pointer `/id`, number, parameter `id` and 200.
2. **Create test → Run tests…**. Approve the one test, check that it plans two local requests, authorise the loopback target and POST, then **Run approved tests**. Verify POST 201 and GET `/items/17` 200 in evidence.
3. Change **Verdict** and immediately click **History** twice. Repeat by typing `items` into **Search results** and clicking **History** directly. If the read is still pending, expect **Opening history…**. After the read completes verify the history list stays visible. **Open results** for the same run. Compare revision, outcome and request counts. Repeat in both themes.
4. Reopen the API and request builder. Choose the saved GET under **Start from** and check the fixed numeric ID is still 17. The saved GET appears once in the follow-up list. Repeat the POST with `{"name":"rejected"}` and unchanged expectations. Expect only one dispatch, POST 400, a failed assertion and no dependent GET. Reopen the original run and confirm both successful steps remain.

## Warehouse

Follow the [two warehouse exercises](api-workspace.md) with all six operations, complete mode, high variance, pairwise, limit 1,000 and seed 27. Resolve 91 POST shipments with 422 and the other 453 unresolved cases with 400. Approve 1,000. Expect 1,000 passes on the clean fixture, then 847 passes and 153 assertion failures with synthetic defects on the same approval. Reopen both runs.

Record the commit, browser, theme, run and revision IDs, counts, expected and observed outcomes and redacted screenshots for differences. Stop on any unexpected external send. Browser Back and a dedicated empty-response demo are outside this retest.
