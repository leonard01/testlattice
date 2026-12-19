# Conditional tests · experimental preview

Use synthetic pages only. Use Node 22 and run `npm ci` and `npx playwright install chromium` on a fresh checkout. Start `npm run start:demo`. In another terminal run `node dist/demo/conditional-fixture.js`. The second process is opt-in. Close both with Ctrl+C.

## One-time preparation

1. Open [practice settings](http://127.0.0.1:3204/setup). Select stock, enabled, eligible and delivery. Leave duplicate off. Choose **Apply and reset log**. Each run starts from the same [shop URL](http://127.0.0.1:3204/). Use one operator at a time. No account or actual sign-in is involved.
2. At [TestLattice](http://127.0.0.1:3100/) open **Discovery → Elements → New suite**. Name it `Practice shop`, enter `http://127.0.0.1:3204/` for Page 1 URL and choose **Create suite**. Choose **Scan a single page**, enter the same Page URL and choose **Scan page**.
3. For each of the ten controls use **Use suggested name**, select its checkbox and choose **Save selected elements** once. Wait for ten saved positions. For scan-time crops enable both preview options before scanning.
4. Open **Visual Test Builder (Experimental) → + New Test**. Give each example below a unique test name, choose **Create test**, check the shop on **Begin test** and choose **Add Step → IF condition**. Try **Save draft**, **More actions → Clear canvas**, **Open draft** before finishing configuration. The incomplete IF remains editable.
5. The first observation appears at the top of Properties. Choose the observation first, then its condition element and any required expected value. Use **Add condition** for extra rows, **Add group** for nesting, and AND or OR when there are multiple children. Open **Advanced options** for the condition page, timeout and target refresh. Choose **Insert on TRUE** or **Insert on FALSE**, then **Action** in the popup. Choose the indicated saved button and **Click**. Each insertion on an IF goes at the beginning of its arm. Use the + after an existing card to extend a path. Empty arms lead directly to the explicit Join.
6. With no insertion selected, add **Add Step → Action → Finish visit (Button) → Click** and **Add Step → Verification** with its default exact visible page text. Enter `Visit complete` as Expected text. These common steps follow the outer Join. Use **More actions → Standard editor** to inspect the grouped logic and both arms. Return via **Graphical builder**. Check **Validate**, then **Approve** and confirm.
7. Choose the saved revision's **Run approved v1 → Run this revision**. After each run refresh the settings page and compare its Effects log with the table. Change starting state using **Apply and reset log**, then run the *same revision* again. Keep enabled checked unless testing a disabled Buy now button. Clear the canvas between examples.

## Six journeys

| Test name | Configure IF and arms | States and expected effects in order |
|---|---|---|
| Stock | In stock checked. TRUE Reserve item, FALSE Notify me | stock on → reserve, continue. Off → notify, continue |
| Availability | In stock checked. Add condition, keep AND, Buy now enabled. Same arms | stock and enabled on → reserve, continue. Disable enabled → notify, continue |
| Fulfilment | Delivery checked. Add condition, select OR, Collection checked. Same arms | collection only → reserve, continue. Neither → notify, continue |
| Eligibility | In stock checked. FALSE Notify me. Insert on TRUE → IF condition. Inner Eligible checked with TRUE Reserve item and FALSE Notify me | Both on → reserve, continue. Only stock → notify, continue. No stock → notify, continue with inner IF not evaluated |
| Member | Member checked represents synthetic signed-in state. TRUE Reserve item, FALSE Notify me | member on → reserve, continue. Off → notify, continue. Shared check passes once |
| Ambiguity | Reuse Stock without rescanning. Enable duplicate only after approval | ERROR. No effects, no selected edge, both arms unknown. Turn duplicate off to recover |

**Inspect history** shows individual IF decisions and retained outcome counts for this revision. Expand Conditions to inspect individual evidence. Compare two runs and check that only selected edges count. Run a standard and conditional test together via **Run Tests** in the same suite.

## Nested presentation and failure checks

1. Add a third IF inside the eligibility TRUE arm. Use Delivery checked AND an OR group containing Collection checked and an AND group containing Buy now enabled and Quantity input value `0`. Check parentheses and identifiers in both views. Check **Collapse branches**, **Find nodes** by item ID and **Next match**, then drag a card and use **Undo**, **Redo** and **Auto layout**.
2. At 520 px wide and desktop width, inspect both themes, collapsed and expanded paths, shared continuation and long condition summaries. Fit view prioritises the entire shape. Zoom in or use search to read dense graphs.
3. Try changing a shared check to `Visit impossible`, validate and approve a new revision. A selected edge is still exercised on an assertion failure. Compare with the original passing revision. Set a valid nonmatching condition to 10 seconds and cancel during observation. No alternate arm should run.
4. Report version, viewport, theme, node IDs, fixture selections, observed effect sequence, run ID, exact validation or error message and any unexpected outcome. Use only synthetic screenshots. Keep sign-in details, credentials and private sites out of this workflow.

See [execution contract](../conditional-testing.md) for matching rules and preview limits.
