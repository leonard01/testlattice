# Graphical tests in a named suite

Use a fresh synthetic workspace with Node 22. Run `npm ci`, `npx playwright install chromium` and `npm run start:demo`. Once the build finishes, run `node dist/demo/conditional-fixture.js` in another terminal. Stop both with Ctrl+C when done.

## Insert and reopen a conditional test

1. Open [practice settings](http://127.0.0.1:3204/setup). Check stock, enabled, eligible and delivery. Leave duplicate off and choose **Apply and reset log**.
2. At [TestLattice](http://127.0.0.1:3100/) choose **Discovery → Elements → New suite**. Enter `Practice shop` and Page 1 URL `http://127.0.0.1:3204/`. Keep **Starting page** checked. Choose **Create suite**. Under **Scan a single page**, enter that URL and choose **Scan page**. Use the suggested names, select the ten controls and choose **Save selected elements**.
3. Choose **Visual Test Builder (Experimental) → New Test**, enter `Practice stock` and choose **Create test**. Confirm the header shows the name, graphical type, unsaved status and suite. Check the shop URL on **Begin test**.
4. Choose **+ IF**. In Properties set **Observation** to **checked** and **Condition element** to **In stock**. Choose **Insert on TRUE**. The popup identifies TRUE and the two ends of the connection. Choose **Action**, then **Reserve item (Button)** and **Click** in the selected card's Properties. Select the IF again and repeat with **Insert on FALSE → Action**, **Notify me (Button)** and **Click**.
5. Open the TRUE connection's **+** with Enter. Use the arrow keys and Escape. Confirm focus returns and no node was added. In **Appearance → Light**, open the **+** after Notify me and click outside. Confirm the popup identified FALSE and the graph stayed unchanged. Return to Dark.
6. Use **+** before Reserve item to insert **IF condition**. Inspect the new inner TRUE and FALSE positions, then **Undo**, **Redo** and **Undo**. Check that the original actions are back in order. Try **+** after Reserve item, choose **Action**, confirm selection in Properties and undo.
7. After the outer Join add **+ Action**, **Finish visit (Button)** and **Click**. Add **+ Verification** with exact visible page text `Visit complete`. Choose **Save draft**. Reload, open **Test Management**, select **Practice shop** and filter by **Drafts**. Expect one graphical draft and zero approvals. **Approved tests** hides it. Clear any search and use **All suites → Drafts** to locate it again.
8. Choose **Open draft**. Confirm both paths, continuation, expected text, status and suite. Choose **Verify → Entire test → Review scope → Confirm and verify**. Expect a scope pass and `reserve, continue` in the refreshed practice settings Effects log. Close results. Verify creates no approved revision.
9. Choose **Validate**, review the result and choose **Approve**. Confirm the approval. Expect **Run saved revision** and a locked suite under **Test details**. In **Test Management → All**, expect one approved entry for Practice stock. Existing approved tests should still be available. Ordinary saved-flow pickers explain where to find graphical tests.
10. Choose that row's **Run Tests**. Confirm Practice shop and version 1. Select only Practice stock and choose **Run selected suite**. Expect a pass on TRUE with `reserve, continue`. Uncheck stock at practice settings and choose **Apply and reset log**. Return to **Run Tests** and run the same suite selection again. Expect a pass on FALSE with `notify, continue`. Check both results in **Test Execution History** against version 1.

## Check suite changes separately

1. In **Discovery → Elements → New suite**, create `Other suite` with Page 1 URL `http://127.0.0.1:3204/setup`. Return to Practice shop and create a separate graphical test named `Move check` with the shop as its starting page. Save the empty draft.
2. Choose **Test details → Test suite → Other suite → Move draft** and confirm. The missing shop page must block the move and leave the original intact. Cancel. Add `http://127.0.0.1:3204/` as a starting page in Other suite and refresh.
3. Reopen Move check and repeat the move. Confirm the new suite in the header. In Test Management, filtering to Practice shop hides Move check. **All suites** shows it once under Other suite. Reopen it and check the starting page. Practice stock and its execution history must stay in Practice shop.

Only saved drafts without an approved base can move. A nonempty graph must validate against the destination with its original pins. Suite components and reviewed destinations stay bound to their suite. Record any difference with the commit, browser, theme, step, suite, test, revision, expected and actual result, and synthetic screenshot or Effects log.
