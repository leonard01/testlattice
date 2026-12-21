# Protected properties and five example APIs

Use Node 22 and a clean isolated checkout. Run `npm ci --include=dev`, `npx playwright install chromium`, then `npm start`. Open [API Testing](http://127.0.0.1:3100/api-testing) on the port printed at startup. Leave external switches unset for design checks. Use the [example catalogue](../../examples/api-specifications/public/README.md) for the exact source links, bases, synthetic shapes and operator limits.

## Offline Petstore comparison

1. Choose **+ New Suite** and enter **Optional input review**. Upload `examples/api-specifications/public/petstore-v3.json`. Under **Override base URL** enter `https://petstore3.swagger.io/api/v3`. Choose **Import specification**.
2. Leave all 14 supported operations selected. Choose Complete with 1,000 tests, high variance, seed 27 and pairwise combinations. Choose **Generate tests**. On first use inspect the recommended settings and cancel. Confirm no generation. Repeat, explicitly confirm the recommended settings and generate.
3. Expect 911 eligible and 89 requiring review. Inspect POST /user and POST /user/createWithList. Confirm the protected password is absent from the request and is listed as a coverage omission. Inspect GET /user/login. The omitted protected parameter remains blocked. Do not enter any credentials.
4. Use **Save Suite**, restart the server and explicitly reopen the named suite. Confirm the same policy, requests and counts. Follow [the compatibility checks](api-policies.md) for saved-suite isolation and warehouse verification.

## Separate public exercise only with fresh permission

1. Confirm current provider terms and exact shapes. Leave POST disabled unless separately authorised. Stop on an unexpected target, changed specification, HTTP 429, credentials, redirect or provider restriction. Never retry automatically. Use one review process.
2. For each permitted provider, choose **+ New Suite**, enter a distinct name and use **Example APIs and import help**. Check **Import from an authorised HTTPS URL**, paste the official URL and import. For Expand Testing use the exact embedded link. Check the source digest and base. URL import contacts only the document host.
3. Choose **Clear** in Operations and select the two operations below. Generate up to 60 cases using the same policy and seed. Review the coverage and warnings. Use **Save Suite**, return to the empty landing page, select the suite and **Open Suite**. Confirm it has the same generated set. Never run the generated batch against a public host.
4. Only with permission, enable the single relevant switch from the catalogue in the environment of the server and restart. Reopen the saved suite. Use **Request builder → Start from** to select one listed template. Remove unused optional parameters. Use the exact synthetic JSON from the catalogue for POST. Save the request and enter the expected status plus an explicit body check. Create the test and save. Choose **Run tests…** and approve just this one case. Confirm no request has been sent. Check the target and count, then authorise the request, separately confirm any POST, and run once.
5. In Results inspect the actual HTTP status, assertions and evidence. Restart, reopen the saved suite and compare historical results. Report discrepancies with the commit, source digest, operation, expectation, status, warning and redacted screenshot. Never attach raw request headers or credentials.

| Example | Single GET | POST selection |
| --- | --- | --- |
| Petstore | /store/order/{orderId} with numeric orderId 1, 200 and /id equal to 1 if the shared record exists | /store/order for design only. No public POST |
| Fake REST API | /api/v1/Authors/{id} with numeric id 1, 200 and /id equal to 1 | /api/v1/Authors, 200 and /firstName equal to Test |
| DummyJSON | /test, 200 and /status equal to ok | /products/add, 201 and /title equal to TestLattice |
| HTTPBin | /json, 200 and /slideshow/title present | /post, 200 and /json/message equal to TestLattice |
| Expand Testing | /health-check, 200 and /success true | /echo, 200 and /echoed containing TestLattice |
