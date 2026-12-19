# Visual Test Builder (Experimental)

Use **Advanced options** in Properties for the node name, an inferred page, wait settings and alternative assertions. The **+** on a connection opens the same choices as **Add Step** at that position.

Run `npm ci`, `npx playwright install chromium` and `npm run start:demo` using Node 22 in a clean checkout. Open http://127.0.0.1:3100/. Use the bundled practice site only.

For the connection, transition and grouping workflow, see [Connect and group draft steps](visual-connections.md).

## Arrange a new test without saved assets

1. Open **Discovery → Elements → New suite**. Name it `Project setup`, enter `http://127.0.0.1:3203/` and choose **Create suite**. No scan is needed.
2. Choose **Visual Test Builder (Experimental)**. Select **+ New Test** in the header. Enter `Browse packages`, description `Review project settings` and suite `Project setup`. Choose **Create test** and confirm the starting page from step 1 on **Begin test**. Expect Start and End with a single arrow.
3. Select **Add Step → Action** and enter `Enter project name` in **Node name**. Select **Add Step → Verification** and name it `Check heading`. Select the **+** on the arrow between them, then **Reusable flow**. Name it `Choose environment`. Add **Add Step → Page transition** and name it `Open catalog`. Expect four draft nodes and five arrows. No target or expectation has been configured.
4. Select **Move earlier** to put Open catalog before Check heading. Drag it away and use **Auto layout**. The order should stay unchanged. Select **Duplicate**, rename the copy, then use **Undo** twice to remove the rename and duplicate. Use **Redo** to restore the copy.
5. Focus a card and press **Ctrl+C**, **Ctrl+V**, **Delete** and confirm deletion. Try **Ctrl+Z** and **Ctrl+Shift+Z**. With the cursor inside Node name, these shortcuts should edit text. Start and End cannot be deleted or copied.
6. Select a draft node and **Disconnect incoming arrow**. Check the warning. Undo the disconnection and confirm that the arrow returns. Open **More actions → Test details**, change the description, apply and undo it.
7. Cancel **More actions → Clear canvas** and check that the draft survives. Clear again and confirm. The draft and its undo history should be gone. No test was saved, approved or executed. Report the affected node, order, shortcut, viewport and actual result if any step differs.

## Create a two-page source

1. Open **Discovery → Visual Test Builder (Experimental)**. With no suite selected, expect guidance to choose one.
2. Under **Elements**, select **New suite**, enter `Package selection` and `http://127.0.0.1:3203/`, then **Create suite**. Use **Add page** and **Add to suite** for `http://127.0.0.1:3203/catalog`.
3. Choose **Scan a single page**, enter `http://127.0.0.1:3203/`, and select **Scan page**. In Found elements, use the suggested names and select **Project name** and **Open catalog**. Select **Save selected elements**.
4. Under **Flows**, select the starting URL in **Pages for flows**. Choose **New Flow**, name it `Browse packages`, then use **Add step** twice. Enter `Sandbox project` with **Project name (Text field) → Enter text**. Use **Open catalog (Link) → Click** for the second step.
5. Expand step 1. Select **Wait for next step**, set the target timeout to 5 seconds and maximum wait to 3 seconds. Choose **Switch page**, set the expected destination to `http://127.0.0.1:3203/catalog` and the observation window to 3 seconds.
6. Select **Save flow**, **Review destination**, then **Run and review**. Check the exact reached URL. Add **Visible heading** with expected text `Package catalog` and save the flow.
7. In **New Test**, select the suite and saved flow, enter `Package approval`, generate the draft, review it, approve all steps and save the test. Keep the saved-flow provider selected.

## Configure draft nodes

1. Use the suite and saved items from **Create a two-page source** above. Under **Discovery → Visual Test Builder (Experimental)** choose **+ New Test**, enter `Review project settings`, choose **Create test** and check **Begin test → Starting page** is `http://127.0.0.1:3203/`. Open **Advanced options** for specialised verification controls.
2. Select **Add Step → Action**. Choose **Project name (Text field)** in **Saved element**. Check the suggested name and preview availability message. Only **Enter text** and **Clear text** should be available. Choose **Enter text** and type `  Sandbox project  ` with two spaces at each end. Enter `Type name` in **Node name**.
3. Change **Associated page** to the catalog. Cancel, then repeat and confirm. Expect the old target and value to clear. Undo and check the original spaces and custom name. Try changing to **Clear text**, confirm and undo. Check **Duplicate** and edit the copy independently.
4. Select **Add Step → Verification**. Choose **Text**, **Target by → Role**, **Role → heading**, **Matching → Exact** and **Scope → Target**. Leave the expectation blank and check the warning. Select **Expect empty string**, undo, then enter `Project setup`. Switch cards and check the retained text.
5. Add another verification. Choose **Count (including zero)**, **Role → button** with accessible name `Delete project`. Enter `-1` and then `0` in **Expected count**. Only the negative number should show a warning. Add a URL check with `/catalog`. An unrelated origin must show a warning.
6. Select the first action and **Wait for next step**. Set **Target timeout for this step** to 15 seconds and **Maximum wait for the next step** to 1 second. Move a card and use **Auto layout**, undo and redo. Reopen timing and check both limits. Neither sets a delay or a destination observation window.
7. Add **Add Step → Reusable flow**, choose **Browse packages**, expand it and inspect the destination observation window. Collapse and duplicate. Replace one instance through **Replace saved flow**, undo and inspect the original revision. Verify the saved flow under **Flows** still uses the original input and timings. Clear the draft before continuing.
8. Report any mismatch with the control, expected and observed result, instance, revision, theme and viewport. Use synthetic values only. This preview checks form completeness and never approves or runs the draft.

## Inspect and rearrange

1. Return to **Discovery → Visual Test Builder (Experimental)**. Select the active suite if needed. Add **Browse packages**. Check its revision, three steps and two pages.
2. Select **Expand flow**. Follow the arrows through the two actions, transition and heading check. Select each card. Verify both exact URLs, input, timeout, next-step wait and heading expectation against the values above.
3. Drag a card past another. Confirm the arrows follow it and step numbers stay in order. Use **Auto layout**, then move a card with the arrow keys. Drag the background, zoom in and out, and use **Fit view**. All cards should be visible again.
4. Select **End** and **Disconnect incoming arrow**. Expect a missing arrow and a disconnected path warning. Select **Reconnect**. Collapse the reusable flow and add it again. The second copy starts on a different page from the first copy's destination. Expect a disconnected page warning.
5. Use **More actions → Clear canvas** and open **Package approval**. Confirm its original values. Return to **Flows**, expand all steps and check the exact values again. This inspection leaves the source intact. For an editable graphical draft, follow [save and approval](visual-persistence.md) and [run the approved revision](v0.4-graphical-execution.md).
6. Repeat inspection in light and dark appearance and at narrow width. Report the source name and revision, step, expected and actual behavior, viewport and theme. Include screenshots only for this synthetic fixture.
