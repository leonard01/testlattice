# Named suites and approved tests

**Test Management** organises approved tests into flat named suites for a single website origin. Each approved test keeps its exact starting URL, including its path. Tests without a named assignment stay in the default website group.

## Create and use a named suite

1. Open **Test Management → New suite**. Enter a name such as `Journey smoke` and the website URL, for example `http://127.0.0.1:3201`.
2. To move an approved test to the suite, choose **Add existing test** and select it. You can also choose the named suite while reviewing and approving a new test.
3. Open **Run Tests** and select the suite. Run one approved test, or select up to ten tests and choose **Run selected suite**. Tests run sequentially in separate browser contexts.
4. Open **Test Execution History**. The **Current** suite filter uses saved membership. The **As run** filter uses the name and members recorded when the tests ran. **Show graphs** offers the same distinction.

Use **Move** to assign a saved test to another named suite on the same origin or to its default website group. Deleting a named suite returns its tests to the default group and preserves completed reports. Use the separate test deletion action to remove an approved test.

Suite assignments live separately from approved tests in `generated/test-suites.json`. If the suite changes while an approval is open, review and confirm the new choice before saving. Older saved tests without a source URL remain in **Older / unassigned scripts**. Use **Assign older script to website URL** in Run Tests before assigning one to a named suite.

To try this with bundled pages, run `npm run start:demo`. Make and approve one flow test for `http://127.0.0.1:3201/two-page/start` using **Visible heading → Find text → Choose an item**. Repeat at `http://127.0.0.1:3201/two-page/details` with `Item details`. Put both in the same suite, run them together, and check that History records each original URL.
