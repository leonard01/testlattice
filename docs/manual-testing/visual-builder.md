# Visual Test Builder preview

Run `npm ci`, `npx playwright install chromium` and `npm run start:demo` using Node 22 in a clean checkout. Open http://127.0.0.1:3100/. Use the bundled practice site only.

## Create a two-page source

1. Open **Discovery → Visual Test Builder (Experimental)**. With no suite selected, expect guidance to choose one.
2. Under **Elements**, select **New suite**, enter `Package selection` and `http://127.0.0.1:3203/`, then **Create suite**. Use **Add page** and **Add to suite** for `http://127.0.0.1:3203/catalog`.
3. Choose **Scan a single page**, enter `http://127.0.0.1:3203/`, and select **Scan page**. In Found elements, use the suggested names and select **Project name** and **Open catalog**. Select **Save selected elements**.
4. Under **Flows**, select the starting URL in **Pages for flows**. Choose **New Flow**, name it `Browse packages`, then use **Add step** twice. Enter `Sandbox project` with **Project name (Text field) → Enter text**. Use **Open catalog (Link) → Click** for the second step.
5. Expand step 1. Select **Wait for next step**, set the target timeout to 5 seconds and maximum wait to 3 seconds. Choose **Switch page**, set the expected destination to `http://127.0.0.1:3203/catalog` and the observation window to 3 seconds.
6. Select **Save flow**, **Review destination**, then **Run and review**. Check the exact reached URL. Add **Visible heading** with expected text `Package catalog` and save the flow.
7. In **New Test**, select the suite and saved flow, enter `Package approval`, generate the draft, review it, approve all steps and save the test. Keep the saved-flow provider selected.

## Inspect and rearrange

1. Return to **Discovery → Visual Test Builder (Experimental)**. Select the active suite if needed. Add **Browse packages**. Check its revision, three steps and two pages.
2. Select **Expand flow**. Follow the arrows through the two actions, transition and heading check. Select each card. Verify both exact URLs, input, timeout, next-step wait and heading expectation against the values above.
3. Drag a card past another. Confirm the arrows follow it and step numbers stay in order. Use **Auto layout**, then move a card with the arrow keys. Drag the background, zoom in and out, and use **Fit view**. All cards should be visible again.
4. Select **End** and **Disconnect incoming arrow**. Expect a missing arrow and a disconnected path warning. Select **Reconnect**. Collapse the reusable flow and add it again. The second copy starts on a different page from the first copy's destination. Expect a disconnected page warning.
5. Use **Clear canvas** and open **Package approval**. Confirm its original values. Return to **Flows**, expand all steps and check the exact values again. The canvas cannot save, approve or run tests.
6. Repeat inspection in light and dark appearance and at narrow width. Report the source name and revision, step, expected and actual behavior, viewport and theme. Include screenshots only for this synthetic fixture.
