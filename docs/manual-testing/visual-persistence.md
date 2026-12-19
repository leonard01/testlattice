# Graphical drafts and approved revisions

Use **Advanced options** in Properties for the node name, an inferred page, wait settings and alternative assertions. The **+** on a connection opens the same choices as **Add Step** at that position.

Use Node 22 in a clean checkout. Run `npm ci`, `npx playwright install chromium`, then `npm run start:demo`. Open http://127.0.0.1:3100/ and use synthetic data only. Keep the same browser profile and local address for recovery. Do not use a real account.

## Save an unfinished graph

1. In **Discovery → Elements → New suite**, enter `Package selection` and `http://127.0.0.1:3203/` for **Page 1 URL**. Select **Create suite**, then **Add page**. Enter `http://127.0.0.1:3203/catalog` and choose **Add to suite**.
2. In **Visual Test Builder (Experimental)** choose **+ New Test**. Enter `Catalog review`, select the suite, choose **Create test** and check the first URL on **Begin test**.
3. Add **Add Step → Verification**, open **Advanced options**, set **Assertion** to **URL**, leave the expected URL blank and disconnect the incoming arrow. Move the card. Turn on **View → Group by page**. Choose **Save draft**. Expect **Incomplete**. Clear the canvas, then choose **Open draft**. Expect the same grouping, disconnected cards and blank field. Turn grouping off to see the position.
4. Choose **Validate**. The connection error must prevent approval. Choose **More actions → Clear canvas** and confirm if prompted. Delete the incomplete draft, first cancelling, then confirming. Check that the pages remain.

## Review a two-page approval

1. Follow steps 3–6 of [Create a two-page source](visual-builder.md#create-a-two-page-source) using the same suite. The saved flow should be `Browse packages`. Scanning and the explicit Flows review contact the fixture during setup.
2. Return to the builder and create `Package check` starting at `http://127.0.0.1:3203/`. Add **Add Step → Reusable flow**, select **Browse packages**, then **Expand flow**. Add **Add Step → Verification → Advanced options → Assertion → URL**. Save the draft, then validate with a blank URL. Expect an actionable error.
3. Set **Expected URL** to `/catalog`. Reload, accept the browser warning if shown and return to the builder and same suite. Choose **Recover**. Expect unsaved edits with the flow expanded. **More actions → Discard changes** and confirm to see the blank saved value again. Enter `/catalog` again.
4. **Validate** should show five steps. Choose **Approve** and confirm, then **Inspect**. Expect one initial navigation, fill with `Sandbox project`, click, exact heading check for `Package catalog` and URL check for `/catalog`. No extra navigation or run should appear. Close inspection.
5. Choose **Edit as draft → More actions → Test details**, rename to `Package revision` and **Apply changes**. Save, validate and approve. Filter **Library status → Approved** and search for each name. Inspect both versions. The original name and values must survive. The standard editor still handles ordinary tests.
6. Choose **Duplicate** and name the copy `Separate check`. Edit and **More actions → Save as new** with a distinct name. Delete only the new draft. Confirm the original revisions and duplicate remain.
7. Open the duplicate in two tabs. Change the name in each. Save one, then try saving the other. Expect a stale-copy warning with edits retained. Reload the second tab and choose **Recover as new**. Save under another name. Neither original should change.
8. In a working copy duplicate a flow node. In **Flows** save a change on the same source page. Return to the builder and **Refresh library**. Select one instance and choose **Review update**. Compare revisions and values, choose **Keep original**, then repeat with **Update this instance**. Only that instance should change. If the journey also needs destination review, complete it in Flows first. Remaining stale references must block validation.

## Limits and reporting

- Use **Page transition → Explicit navigation** for same-origin navigation. For a click-triggered transition, choose the preceding click and use **Review destination** before approval.
- Validation checks configuration and dependencies only. Use **Run saved revision** to execute the approved snapshot. An unsaved edit stays in the working copy. Older unsigned approvals require fresh review and approval. See [execution and history](v0.4-graphical-execution.md).
- A suite that holds graphical drafts or approved revisions cannot be deleted in this preview. A revision remains available even if its original flow changes. The builder can show an unavailable pin but cannot recreate missing historical flow content.
- Recovery is local to this browser origin and workspace, up to 12 records of 512,000 characters each. Browser storage is readable locally. Never enter credentials or secrets. Pattern checks cannot detect all sensitive free text. Use explicit save before changing browser profiles. Undo history is session-local.
- The server accepts up to 2 MiB per graphical request, 500 authored nodes, 501 links and 10,000 presentation entries per collection. Most free-text draft fields allow 20,000 characters. Approval uses stricter canonical limits, including 100 steps with the initial navigation. Validation expires after ten minutes. Changes to saved layout also require a new validation ticket. See [validation and canvas controls](visual-review.md).
- Report the screen, action, expected and actual value, version, viewport and whether recovery was available. Use synthetic evidence only.
