# Group flows and portable authoring data in 0.3.7

## Build and verify a two-page flow

1. In Discovery → Elements, open **Suite pages** and create a suite containing the basket and checkout URLs. Scan and save the relevant controls on each page.
2. In **Test Management**, open **Manage reusable flows**. Select the group and suite. Create and save a checkout flow containing a checkout control.
3. Start a new basket flow. Add a basket click, choose the saved checkout flow, and select **Add flow**. New steps and reusable flows append to the end. To add a manual step, open **Add step**, choose the element and interaction, then select **Insert step**. Use **Move up** or **Move down** to reorder items. Expand an insertion to inspect its pinned revision and steps. **Finish on page** can assert a final landing page after the last click.
4. Save and select **Verify with test run**. Inspect the click and the first checkout step. A link hint shows a possible destination. Verification checks where the browser actually went. A wrong page stops execution before the next control. A missing control on the correct page fails on that step.
5. Select **Review as test**, approve the reviewed steps, then run the saved test in **Run Tests**. Compare the page evidence and component revisions in the run result. The runner keeps the same browser session across the journey.

## Edit a shared flow

Open its saved definition and make an edit. On save, inspect the direct and indirect consumers, their revision numbers and insertion counts. Choose all, selected consumers, or a separately named variant. Cancel discards the proposed save while retaining the editor draft. Unselected consumers retain their pinned revisions. A boundary change or an insertion with local overrides can require an independently named variant. Approval and past execution results continue to refer to their original snapshot.

## Transfer a workspace with the website offline

In Test Management, open the import/export controls. Export the workspace, or select page catalogues, flows, components, test drafts, reviewed flow tests or named suites. The version 1 JSON bundle contains an ordered manifest of typed records and a SHA-256 integrity checksum. A selective export follows references to saved dependencies. An unresolved element ID remains in its original step.

On import, select a bundle, review its manifest and confirm. Exact matches are reused. Choose independent assets to omit conflicts, or use a fresh workspace to preserve both definitions. The import reports saved targets missing from the bundle and retains those references for repair. Imported flow tests are available for local review and approval. A successful local run records new execution evidence.

The format covers authoring data. Execution history, credentials, cookies, transient scans, generated approval signatures and free-text generation instructions are excluded. Review ordinary test inputs before sharing. Version 1 readers reject incompatible versions and invalid checksums. To exercise rollback and re-import, run the release unit tests. The browser regression also covers approval, replay and reopening the transferred bundle after a server restart.

```sh
npm run build
node --test tests/unit/group-flow-release.test.mjs
npx playwright test tests/group-flow-release.spec.ts
```

## Elements-to-Flows handoff

Select a group and page in Elements, then open Flows. The flow editor opens with that exact group and member page. An existing draft in another group stays visible and offers an explicit switch. Cancelling the switch keeps its edits. If the selected page was removed, choose a current member before adding a step.

## Group defaults in Test Management

Each new or existing page group starts with its own named test suite. Groups can contain the same pages and still have independent suites. If the proposed name already belongs to a suite on that website, the new suite gets a numbered name, such as **Books (2)**.

To change the default, open **Test Management**, select the current suite, and expand **Manage page groups**. Choose the group and a destination suite on the same website, then select **Move group**. The next test approved from a group flow uses that suite. Earlier approvals retain their membership and execution history. The assignment travels with a suite export and survives reopening the workspace.

## Suite pages and scan progress

The active test suite follows the author from Discovery and Flows into Test Management, Run Tests and Test Execution History. History uses current suite membership for this filter. The recorded result retains the suite identity from execution. When several page groups belong to one suite, choose the group containing the flow's pages.

In **Discovery → Elements → New suite**, enter the first URL and choose **Find linked pages** to scan it in the dialog. You can also enter pages manually. **Create suite** retains the first-page scan when available. **Add first page** in an existing empty suite queues its single-page scan after saving.

The suite table shows ten pages at a time and reports scan progress across the entire group. Search by name or URL. Select a page to see its full address, last scan and elements. **Saved at scan** counts the saved elements at the time of that observation. **Rescan page** refreshes it. Select a failed page to view the reason and choose **Retry scan**. For groups with more than five pages, **Scan pages** opens a picker for up to five members per scan.

Open **Suggested pages** to search eligible links across all result pages. **Found on** identifies the source, and **+N** expands the other sources for the same destination. When several sources are available, use the source filter to narrow the list. Select across pages and filters, then choose the **Add** button showing the selected count. Added pages start unscanned. Use **Manage pages** to edit the group or mark starting pages. **Test Management → Rename suite** changes the suite name.

[Manual acceptance with the bundled practice site](manual-testing/v0.3.7-suite-pages.md)
