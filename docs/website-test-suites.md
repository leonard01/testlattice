# Named suites and approved tests

**Test Management** organises approved tests into named suites whose pages can span several origins. Each approved test keeps its exact starting URL, including its path. Tests without a named assignment stay in the default website group.

## Create and use a named suite

1. Open **Discovery → Elements → New suite**. Enter `Journey smoke` and the exact URL of the first page. Add the other pages with **Add page**. Check which URLs are eligible starting pages.
2. Select the suite when approving an ordinary test. For graphical work, **+ New Test** uses the selected suite. Check the starting page on **Begin test**, save the draft and validate and approve it before running. Find unfinished tests under **Test Management → Drafts**.
3. Open **Run Tests** and select the suite. Run one approved test, or select up to ten tests and choose **Run selected suite**. Tests run sequentially in separate browser contexts.
4. Open **Test Execution History**. The **Current** suite filter uses saved membership. The **As run** filter uses the name and members recorded when the tests ran. **Show graphs** offers the same distinction.

For an ordinary test use **Move** to choose a compatible suite. For a saved graphical draft without an approved base, choose **More actions → Test details → Test suite → Move draft**. The destination must support the starting page and dependencies. After approval the graphical suite is locked. Resolve saved drafts and revisions before trying to delete a suite. See [graphical suite execution](manual-testing/graphical-library.md).

Suite assignments live separately from approved tests in `generated/test-suites.json`. If the suite changes while an approval is open, review and confirm the new choice before saving. Older saved tests without a source URL remain in **Older / unassigned scripts**. Use **Assign older script to website URL** in Run Tests before assigning one to a named suite.

To try this with bundled pages, run `npm run start:demo`. Make and approve one flow test for `http://127.0.0.1:3201/two-page/start` using **Visible heading → Find text → Choose an item**. Repeat at `http://127.0.0.1:3201/two-page/details` with `Item details`. Put both in the same suite, run them together, and check that History records each original URL.
