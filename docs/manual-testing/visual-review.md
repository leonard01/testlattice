# Review a graphical test

Use **Advanced options** in Properties for the node name, an inferred page, wait settings and alternative assertions. The **+** on a connection opens the same choices as **Add Step** at that position.

Use Node 22 in a clean checkout. Run `npm ci`, `npx playwright install chromium` and `npm run start:demo`. Open http://127.0.0.1:3100/ and use only the bundled synthetic practice site. Keep all real credentials, session data and secrets out of test fields and browser recovery.

## Prepare a reviewed flow

1. In **Discovery → Elements**, choose **New suite**. Name it `Package selection`, enter `http://127.0.0.1:3203/` in **Page 1 URL** and create it. Choose **Add page**, enter `http://127.0.0.1:3203/catalog` and choose **Add to suite**.
2. Choose **Scan a single page**, enter `http://127.0.0.1:3203/` and choose **Scan page**. Use the suggested names for **Project name** and **Open catalog**, select both and choose **Save selected elements**.
3. Go to **Flows** and choose the starting URL under **Pages for flows**. Select **New Flow**, name it `Browse packages` and add **Project name → Enter text** with `Sandbox project` followed by **Open catalog → Click**.
4. Select **Switch page** and enter `http://127.0.0.1:3203/catalog` as the expected destination. Save the flow. Choose **Review destination → Run and review**. Confirm the URL, add **Visible heading** with expected text `Package catalog`, then save. The scan and this explicit review contact the local fixture.

## Find and resolve an error

1. Choose **Visual Test Builder (Experimental) → + New Test**, enter `Catalog review`, select the suite, then choose **Create test**. Check `http://127.0.0.1:3203/` on **Begin test**.
2. Choose **Add Step → Reusable flow**, select **Browse packages** and expand it. Expect one authored node, about four canonical steps including Start, one verification and two visits. Collapse and expand again. The counts should stay the same.
3. Add **Add Step → Verification** named `Catalog outcome`. Choose **URL** and leave the expectation blank. Select **Validate**. Open **Validation** and compare **Errors** and **Information**. Approval must remain disabled.
4. Choose **View → Group by page**. Select **Visit 2 → Collapse visit**. Select the URL error. The visit opens, the card comes into view and its properties appear. Enter `/catalog`. After a short pause the error should disappear while input focus stays in the field. **Validate** should confirm five canonical steps. No run takes place.
5. Turn off grouping to use connection ports. Add **Add Step → Page transition** and select **Explicit navigation** back to the starting URL. In **Suggested next steps**, choose **Add URL check**. Verify the exact proposed URL in properties. Undo, dismiss that idea and select **Auto layout**. The dismissal should survive. Turn **View → Step suggestions** off and on. Connection suggestions have a separate switch.
6. With just the explicit return transition added, validate again. Expect six steps, two pages and three visits. A standalone **After interaction** transition requires the preceding click and **Review destination**. It cannot be approved as a substitute for navigation.

## Explore the canvas

1. Collapse the flow. In **Find nodes**, search for `Project name` and choose **Next match**. Expect a read-only child and the synthetic input in properties. Search `Verification`, use **Previous match** and **Next match**, then search `not present`. Expect no matches.
2. With grouping off, choose **View → Select multiple**. Click **Browse packages** and focus **Catalog outcome** with Tab. Press Space to include it. Use an arrow key or drag one selected card. Both authored cards should move, with unchanged connections. Undo and redo should each take one action. Exit multiple selection.
3. Toggle **View → Minimap**, zoom in, then click away from the centre of the map. Check that the outlined viewport and canvas move together. With keyboard focus on the map the arrow keys pan. Enter **Full screen**. Confirm the validation panel and properties are available. Exit with Escape or **Exit full screen**.
4. Switch **Appearance** between Dark and Light. Repeat at a 390 px viewport. The controls should wrap and panels should stack. Scroll vertically to access the library, canvas and properties. Use **Fit view** after manual zooming.
5. For larger tests, duplicate a configured verification through **Properties → Duplicate**. Search by name, type and page. Compare 10, 50, 100 and 250 authored nodes. A draft can contain up to 500 nodes with a 2 MiB request limit. Browser recovery is separately limited to 512,000 characters per copy. Approval still requires at most 100 canonical steps including the initial navigation and every expanded flow step counted once.

## Review a warning and inspect history

1. Save the first draft and create `Count review` on the starting page. Add a verification, choose **Count (including zero)**, **XPath**, `//aside` and expected count `0`.
2. Choose **Validate** and filter **Warnings**. Check the intended XPath and explicitly select **I reviewed these warnings**. Editing the graph invalidates the ticket and acknowledgement. Validate once more and review the warning again.
3. Choose **Approve** and confirm. Inspect the revision and verify numeric zero. For an approved flow-based revision, **Recorded flow pins and steps** shows its canonical snapshot even after the live source changes. This does not restore the original flow editor or enable execution.
4. Report the exact action, expected and observed outcome, viewport, theme, counts and revision involved. Include only synthetic evidence. For draft conflicts or recovery, see the [persistence checklist](visual-persistence.md).
