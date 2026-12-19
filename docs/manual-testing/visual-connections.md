# Connect and group draft steps

Use **Advanced options** in Properties for the node name, an inferred page, wait settings and alternative assertions. The **+** on a connection opens the same choices as **Add Step** at that position.

Use Node 22 on the development branch. In a fresh checkout run `npm ci`, `npx playwright install chromium` and `npm run start:demo`. Open http://127.0.0.1:3100/. Use only the bundled practice pages at http://127.0.0.1:3203/ and http://127.0.0.1:3203/catalog. Keep this tab open throughout. Reloading discards the draft.

## Prepare the two pages

1. Open **Discovery → Elements → New suite**. Enter `Package selection` and `http://127.0.0.1:3203/`, then choose **Create suite**. Choose **Add page**, enter `http://127.0.0.1:3203/catalog` and select **Add to suite**.
2. Select **Scan a single page**, enter the home URL and choose **Scan page**. In **Found elements**, use the suggested names for **Project name** and **Open catalog**. Tick both controls and choose **Save selected elements**.
3. To inspect a pinned flow too, follow steps 4–6 of [Create a two-page source](visual-builder.md#create-a-two-page-source). These setup steps explicitly run the fixture in Flows. Finish setup before checking requests from the canvas.
4. Choose **Discovery → Visual Test Builder (Experimental) → New Test**. Enter `Page visits`, choose the Package selection suite and select **Create test**. Check the home URL on **Begin test**. Use **Advanced options** for specialised verification controls. Expect Start → End.

## Wire a path out of order

1. Add **Add Step → Verification** first. Name it `Check catalog`, set **Associated page** to the catalog URL, select **URL** and enter `/catalog` as **Expected URL**.
2. Select the solid Start → Check catalog arrow, then **Remove connection**. Alternatively focus the arrow and press Delete. Expect a disconnected warning, no step numbers and an intact Check catalog → End arrow.
3. Add **Add Step → Action**. Name it `Browse catalog`. Choose the home URL, **Open catalog (Link)** and **Click**. A dashed Start → Browse catalog candidate should appear. Dismiss it and select **Auto layout**. It should stay dismissed. Toggle **View → Suggest connections** off and on. This must leave the one authored arrow unchanged.
4. Drag the output on Start to the input on Browse catalog. Use Tab and Enter on Browse catalog’s output and Check catalog’s input. Expect Browse catalog first, then Check catalog. The mismatch warning should offer a transition. Connecting an output to its own input or connecting a second arrow to an occupied port must leave the path intact.
5. To create independent cards while a path is connected, enable **View → Add unconnected**. Add an action. Expect the original arrows to remain unchanged. Undo the addition and disable **View → Add unconnected**.

## Check transitions and visits

1. Select **+** on Browse catalog → Check catalog. Choose **Page transition** and name it `Follow catalog link`. Check the home source, set **Transition type** to **After interaction**, select the catalog destination and choose Browse catalog as **Trigger action**. Use **3 seconds** for **Discovery observation window**. Expect a reminder to review the outcome in Flows. This does not wait or open a page.
2. Choose **Move later**. Expect an invalid link or page warning. Undo and check the same trigger and 3 seconds. Select Check catalog, disconnect its incoming arrow, and accept the matching suggestion. Undo should reopen the gap. Redo should restore the original URL expectation.
3. Add **Add Step → Page transition**, name it `Back to setup`, choose **Explicit navigation** and set the destination to the home page. The source should be the catalog. There should be no trigger picker. Add **Add Step → Verification**, choose **Find text → Visible heading** and enter `Project setup`.
4. Drag a card and try **Auto layout**. Check the same order, expectations and arrows. Turn on **View → Group by page**. Check three separate visits with home, catalog and home URLs. Select Visit 2, **Collapse visit**, check its two steps and visible incoming and outgoing arrows, then **Expand visit**. Turn grouping off and check the original connections.
5. If you created Browse packages, add it from the library. Expand and collapse the flow in both views. Check its two pages, pinned revision and read-only steps. Return to **Flows** and check the source still contains `Sandbox project`.
6. Check that editing did not run or save a test, request credentials or contact the fixture. Report the viewport and theme, source and destination URLs, affected node names, exact actions, expected result and observed behavior. Include synthetic screenshots only.
