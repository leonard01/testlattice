# One approved test, two stock states

**v0.4.0 · Bundled practice shop · Experimental graphical builder**

Can the shop reserve an available item and offer a notification when it sells out? The checkbox is present in both states. Its **checked** value tells us which button the browser should click.

## Set up

1. Follow the [Quick start](../../README.md#quick-start). Once the build finishes, start `node dist/demo/conditional-fixture.js` in another terminal. Use synthetic data in a fresh workspace.
2. Open [practice settings](http://127.0.0.1:3204/setup). Enable stock, enabled, eligible and delivery. Leave duplicate off. Choose **Apply and reset log**.
3. In [TestLattice](http://127.0.0.1:3100/), open **Discovery → Elements → New suite**. Name it `Practice shop`, enter `http://127.0.0.1:3204/` as the first URL and keep **Starting page** checked. Choose **Create suite**.
4. **Scan a single page** using that URL. Choose **Scan page**, use the suggested names and save the checkboxes and buttons, including **In stock**, **Reserve item**, **Notify me** and **Finish visit**.

## Build and check the paths

1. Open **Visual Test Builder (Experimental) → + New Test**. Name it `Practice stock`, choose **Create test** and check the URL on **Begin test**.
2. Choose **Add Step → IF condition**. In Properties choose **checked** for **Observation** and **In stock** for **Condition element**.
3. Choose **Insert on TRUE → Action**. Select **Reserve item (Button)** and **Click**. Select the IF again. Use **Insert on FALSE → Action** to click **Notify me (Button)**.
4. After the Join, append an **Action** to click **Finish visit** and a **Verification** with the exact expected text `Visit complete`. To inspect an insertion point, open its **+** and press Escape to leave the path unchanged.

![The insertion menu identifies the TRUE path and the next action](assets/graphical/insert.png)

5. **Save draft**, then reopen it from **Test Management → Drafts**. Choose **Verify → Entire test → Review scope → Confirm and verify**. Check the Effects log for `reserve, continue`. Verify can change the fixture but adds no permanent execution.
6. Close results, **Validate**, then **Approve** and confirm. Check the saved version before running it.

![Approved revision with both actions leading to the same Finish visit step](assets/graphical/approved.png)

## Check the actual effects

In **Run Tests**, select the suite and only `Practice stock`. Before each run set stock as shown in [practice settings](http://127.0.0.1:3204/setup) and select **Apply and reset log**. Choose **Run selected suite**. Refresh settings to inspect the log.

| Stock | Expected arm | Effects in order |
|---|---|---|
| Checked | TRUE | reserve, continue |
| Unchecked | FALSE | notify, continue |

Reopen both results in **Test Execution History**. Verify the same revision, both outcomes and the shared final check. If both runs reserve, check that the observation is **checked**, reset the fixture and confirm the revision. If the log differs, retain the run ID, expected and observed effects and the failing step. A green heading alone cannot tell you which action occurred.

The [automated walkthrough](https://github.com/leonard01/testlattice/actions/runs/50509341410) exercised both states on `13a6219` using an isolated loopback port. The screenshots show that port. Use 3204 for the manual fixture. Stop both terminals with Ctrl+C. See [nested conditions](../manual-testing/conditional-testing.md) and [coverage rules](../conditional-testing.md).
