# Switch between step and canvas editing

Use Node 22. Run `npm ci`, `npx playwright install chromium` and `npm run start:demo` in a clean checkout. Open http://127.0.0.1:3100/. Use synthetic data only. Browser recovery can contain readable working values. Never enter passwords or session data.

## Start from a standard test

1. In **New Test**, use the demonstration at `http://127.0.0.1:3000/`, select **Prewritten demonstration · no AI** under **Generate with**, enter the name `Lifecycle` and select **Generate draft**. Review each step, confirm the intended steps and choose **Save Test**.
2. Under **Run Tests**, select the website suite and **Lifecycle**. Choose **Edit test**. Select **Graphical builder** above the steps. Confirm the title, file ID and version. The initial navigation should appear once. Start and End are structural.
3. Select the first verification, move it with an arrow key and choose **Edit fields**. Change **Description** to `Review initial status` and choose **Apply changes**. Return with **Standard editor**. The changed description should require review. Switch twice more. The position and text should persist. No run, test copy or approval should appear.
4. Open **Edit fields** on a step in Standard editor. Try **Graphical builder** before applying. The editor should explain how to finish or cancel. The input must remain intact.
5. Cancel that field edit. Review and confirm the steps, then select **Save Test**. Choose **Inspect revision** for the previous file. Check its original description and the absence of editing controls. Return to Standard editor. Only the current version should be in Run Tests.

## Start from a graphical draft

1. In **Discovery**, [prepare the reviewed two-page flow](visual-review.md#prepare-a-reviewed-flow) using `http://127.0.0.1:3203/` and `http://127.0.0.1:3203/catalog`. The initial scan and explicit destination review contact the local fixture.
2. Open **Visual Test Builder (Experimental)**. Choose **+ New Test**, enter `Catalog path`, choose **Package selection** and select **Create test**. Check `http://127.0.0.1:3203/` on **Begin test**. Choose **Add Step → Reusable flow**, then **Browse packages**. Expand the flow.
3. Select **More actions → Standard editor**. Confirm the four canonical steps in order, including one starting navigation. Check the pinned flow revision, click destination and exact heading `Package catalog`. The flow children are read-only.
4. Choose **Add URL check**. Enter `Final location` in **Description** and `/catalog` in **Expected URL / path**. Choose **Apply changes**. Return with **Graphical builder**. Check the new card and earlier positions. Use **Undo** and **Redo** to verify this was one edit.
5. Select **Disconnect incoming arrow** on the last card and try **More actions → Standard editor**. Check the connection error. The disconnected card and expectation must remain. Undo the disconnection and choose **Validate**. Approve only after inspection. This creates an inspection-only revision.
6. In **Standard editor**, edit the last step. Try `https://example.invalid/` as its expectation. The rejected edit should remain available to correct or cancel. Choose **Cancel**, check the old value, then apply `/catalog?case=2`. Return to the graph, validate again and approve. Inspect the earlier revision in the library and check that its original value is intact. Neither revision should be runnable.

## Boundaries to review

- For an IF, **More actions → Standard editor** shows the structure read-only. Return via **Graphical builder** to change arms, grouping or pinned dependencies. Advanced standard-origin actions can remain view-only on the canvas.
- The originating editor owns explicit save and approval. A switch does not generate steps, contact the site, run the test or transfer approval. Standard canvas layout lasts for the open working copy. Saved graphical layout stays with the graph.
- Signed saved flows and historical files open for inspection. Graphical step editing supports descriptions, explicit values, expectations and direct destinations. Use the canvas for pins, targets, ordering and timing. Incomplete paths, unreviewed click destinations and missing pins require correction there.
- Finish a separate graphical draft before opening a standard test on its canvas. Save it and clear the canvas to retain it. Sensitive input checks are heuristic.
- Report the step number, suite, browser, viewport, actual message and affected revision if anything differs. Include synthetic screenshots only. Do not attach browser storage or credentials.
