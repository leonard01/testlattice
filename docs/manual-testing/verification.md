# Verify a working test in v0.4.0

Use Node 22 and synthetic data. On a fresh checkout run `npm ci` (including development dependencies for TypeScript) and `npx playwright install chromium`. Run `npm run start:demo`. After the build, start `node dist/demo/conditional-fixture.js` in a separate terminal. The multi-page fixture already runs with the demo. Stop each with Ctrl+C. Use a new browser profile and unique test and suite names. No API key is needed.

Open [TestLattice](http://127.0.0.1:3100/). For each attempt choose **Verify**, select the **Verification scope** and applicable **Verify target**, then **Review scope**. Check the working snapshot, starting page, possible actions, checks, prerequisites and exclusions. **Confirm and verify** starts a fresh browser. Clicks and submissions can change application data. Use only authorised test pages. Never enter secrets. **Close results** dismisses the view. Use **Cancel verification** to stop an active attempt.

A scoped pass covers the reviewed scope only. After editing the draft, review the scope again. Use [approved runs](v0.4-graphical-execution.md) for permanent evidence.

## 1. Verify an unfinished draft

1. At [practice settings](http://127.0.0.1:3204/setup) select **stock**, leave **duplicate** off and choose **Apply and reset log**. In TestLattice open **Discovery → Elements → New suite**. Name it `Verify shop`, enter `http://127.0.0.1:3204/` in **Page 1 URL** and choose **Create suite**.
2. Choose **Scan a single page**, enter the same **Page URL** and **Scan page**. Use **Use suggested name** and tick the checkbox for each of the ten controls. Choose **Save selected elements**. Open **Visual Test Builder (Experimental) → + New Test**. Name it `Practice stock`, choose **Create test** and check the shop on **Begin test**.
3. Choose **Add Step → IF condition**. Set **Observation** to checked and **Condition element** to In stock. Select IF → **Insert on TRUE** → **Action**, choose **Reserve item** and click as the interaction. Repeat from IF with **Insert on FALSE** → **Action**, **Notify me** and click. After Join add a click on **Finish visit**. Choose **Add Step → Verification** and leave it unconfigured.
4. **Entire test** should be blocked. Choose **Selected individual step** for Finish visit. Choose **Review required prefix**. Confirm that the unfinished card is outside scope, then confirm. Expect four completed operations on the observed path, including opening the page and evaluating the IF. Reload settings to check the effects `reserve, continue`. Neither the opposite action nor the unfinished check should run.
5. Close results. Select the unfinished card and keep the default exact visible text check and set **Expected text** to `Visit complete`. Keep this draft open for journeys 4 and 6.

## 2. Investigate an assertion failure

1. In another tab at [TestLattice](http://127.0.0.1:3100/) open **New Test**. Set **Generate with** to **Prewritten demonstration · no AI**, **Test name** to `Practice tasks` and **Application URL** to `http://127.0.0.1:3000/`. Leave the instructions blank and choose **Generate draft**.
2. In **More actions → Standard editor** on the second step choose **Edit fields**. Set **Expected text** to `7 tasks, 0 completed` and **Apply changes**. Leave it unsaved. Verify **Selected individual step** for `empty`. Only opening the page and the initial assertion should run.
3. Inspect **assertion failed**, the observed `0 tasks, 0 completed`, target, page, duration and timeout. Expect unavailable screenshot and trace evidence. Choose **Go to step**. Change the expectation yourself to `0 tasks, 0 completed` and apply it.
4. Reopen **Verify**. The old result should be outdated. Choose **Verify again**, review and confirm the updated plan. Expect **scope passed**. Keep the results for journey 5.

## 3. Verify the second use of a flow

1. In a fresh tab open **Discovery → Elements → New suite**. Create `Package selection` with `http://127.0.0.1:3203/`. Use **Add page** and **Add to suite** for `http://127.0.0.1:3203/catalog`. Scan the first URL. Use the suggested names and save **Project name** and **Open catalog**.
2. Under **Flows** select the first page and choose **New Flow**. Name it `Browse packages`. Use **Add step** to fill Project name with `Sandbox project` and **Add step** to click Open catalog. Expand step 1, enable **Wait for next step after step 1**, set its timeout to 5000 ms and maximum wait to 3000 ms.
3. Choose **Switch page**. Enter the catalog URL and a 3000 ms observation window. Choose **Save flow → Review destination → Run and review**. Add a **Visible heading** check for `Package catalog`. Save the flow.
4. In **Visual Test Builder (Experimental)** create `Repeated catalog` starting at the first URL. **Add Step → Reusable flow** and choose Browse packages. **Add Step → Page transition**, choose navigate and select the first URL. Add Browse packages again. Use **Add Step → Verification → Advanced options → Text on target** by ID `catalog-project` containing `Project: Sandbox project`, scoped to the target.
5. Switch to **More actions → Standard editor** and verify **Selected reusable flow**. Choose the second Browse packages instance by its distinct key. The plan should include the first visit and return navigation, exclude the final assertion and identify each instance separately. Confirm and inspect the fill, click, destination and heading results for the second instance. Switch back to **Graphical builder** and reopen Verify to find the same attempt.

## 4. Follow the observed branch

1. Use the completed shop draft from journey 1. In the settings tab clear stock and duplicate and apply. Verify **Up to selected step** for the IF. Expect FALSE and an empty effects log.
2. Verify through Reserve item. Expect **target not reached** with no recorded action, including no continuation. Verify through Finish visit and reload settings. Expect `notify, continue` once each.
3. Enable duplicate, apply and verify the entire draft. Expect an evaluation error and no effects. Disable duplicate, enable stock and apply. Verify the entire draft again. Expect TRUE, `reserve, continue` and the text check. Inspect results in the read-only conditional **More actions → Standard editor** too.

## 5. Compare attempts

1. In the task tab from journey 2 use **Temporary attempt** and **Compare with** to choose the two attempts for `empty`. Choose **Compare attempts**. Inspect the two snapshot IDs, changed expectation, unchanged observed value, failed and passed outcomes and measured durations.
2. Switch to **Graphical builder**, reopen **Verify** and verify **Up to selected step** for `add`. Expect four steps. Compare with the two-step attempt. Additional steps should be marked as added to scope and missing evidence labelled unmatched. Verify **Entire test** to exercise all nine steps.
3. The latest five attempts stay in this open working session. **Clear results** removes them after any active attempt ends. Closing the tab or reloading loses the session key. Server memory expires after 60 minutes of inactivity or restart.

## 6. Verify, approve and run

1. Return to the completed shop draft. Check **Execution History** in another tab. No Verify attempt should appear. With stock on and duplicate off, verify the entire draft. A scoped success creates no revision.
2. Turn stock off in settings and reset the log. In the graphical builder choose **Validate**, then **Approve** and confirm. Neither operation should add fixture effects.
3. Choose **Run approved v1 → Run this revision → Inspect history**. Check the single approved run, effects `notify, continue`, and coverage TRUE 0, FALSE 1, ERROR 0. Clear temporary results and check that permanent evidence is unchanged.

## Reporting a difference

Record the revision, browser, editor, fixture settings, selected instance or step, scope, planned exclusions, displayed states, expected and actual effects, and any discrepancy in permanent history. Share only sanitised synthetic evidence. An unavailable dependency requires fresh review. A scope pass proves only the operations it lists. Credential-backed flows remain excluded.
