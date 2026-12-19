# Compact graphical builder acceptance

Use a clean synthetic workspace and Node 22. Run `npm ci`, `npx playwright install chromium` and `npm run start:demo`. Start `node dist/demo/conditional-fixture.js` in a second terminal. Use [TestLattice](http://127.0.0.1:3100/) at 1500 × 1050. Stop both processes with Ctrl+C afterwards.

## Header and validation

1. Choose **Discovery → Elements → New suite**. Name it `Header check`, enter `http://127.0.0.1:3204/` for Page 1 URL, keep Starting page checked and choose **Create suite**.
2. Open **Visual Test Builder (Experimental)**. Check the empty canvas, collapsible **Library** button and Properties panel. Choose **+ New Test** in the header, enter `Shop check` and choose **Create test**. Check that Begin test shows the shop URL. Confirm the test name, suite and unsaved status are always visible.
3. Open **Add Step** with Enter. Check the five step types. Press Escape and confirm no new node. Open it again and select **Verification**. Confirm Properties starts with **Expected text**. Leave it empty, choose **Validate** and select the error. Confirm the verification node is selected and **Approve** stays disabled.
4. In another tab open the [shop](http://127.0.0.1:3204/). Enter its exact heading `Practice store` in **Expected text**. Close the findings strip. Choose **Save draft**. Check the saved status and **Not validated** label even with no recorded errors.
5. Choose **Verify → Entire test → Review scope → Confirm and verify**. Expect a scope pass. Choose **Close results → Validate**. Expect **Validated**. Edit the expected text and check that approval becomes unavailable. Choose **Undo**, check the exact original text and validate again.
6. Choose **Approve** and confirm. The strip shows **Approval saved**. The active action becomes **Run saved revision**. Choose it, then **Run this revision**. Confirm a pass on version 1, close results and inspect the recorded test in **Test Execution History**.

## Start another test with unsaved changes (#372)

1. With the saved shop draft open, edit the heading check to `Practice`. Confirm **+ New Test** remains visible in the header and appears only once.
2. Click **+ New Test**. Confirm the selected suite is **Header check**. Enter `Second shop check`, choose **Create test** and cancel the unsaved-change prompt. The original draft and edited check must survive.
3. Choose **Create test** again and accept the prompt. Expect only Begin and Complete, the same suite and the original shop URL. Check that the previous draft cannot be restored by Undo. Opening the dialog alone must never discard work.

## Branches, navigation and recovery

1. Follow [the practice stock journey](graphical-library.md) using [practice settings](http://127.0.0.1:3204/setup). Use **+ New Test** in the header even when a draft is already open. Compare both effects logs on the same approved file. Check that context menus anchored to a connection or branch use that position.
2. On a new draft, try the AND/OR groups and nested IF in [the conditional journeys](conditional-testing.md). In **More actions → Standard editor** inspect both arms and return through **Graphical builder**. Confirm the same suite, title and graph.
3. Search for `Reserve` in **Find nodes**, use Next match, then clear the search. Try **Zoom in**, **Zoom out**, **Auto layout**, **Fit view** and **Full screen**. In **View**, turn on the minimap. Confirm Escape closes the open menu before exiting full screen. Check that the library and Properties scroll independently.
4. Follow [the two-page source](visual-builder.md#create-a-two-page-source) using `http://127.0.0.1:3203/` and `http://127.0.0.1:3203/catalog`. Use **Add Step → Reusable flow** and choose **Browse packages**. Inspect the flow with **Expand flow**. Add a page transition and check the inferred source under **Advanced options**.
5. Check [recovery and reopening](visual-persistence.md) with an unsaved edit, then inspect **More actions → Test details**, **Save as new** and **Discard changes**. Confirm recovery never silently replaces a saved or approved version.
6. Repeat the header and insertion checks with **Appearance → Light** and **Dark**. Confirm focus visibility, readable labels and different TRUE and FALSE indicators in both themes.

Report the commit, viewport, theme, step, selected suite and revision, expected and observed behavior, and a synthetic screenshot if a check differs. Use separate approval and release review after regression.
