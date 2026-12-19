# Website suite execution history

Open **Test Execution History**. A batch is a dated execution of a recorded set of approved tests. A single run has its own row. **Verify** on a working copy stays temporary. Open a recorded graphical result to inspect the exact revision and selected path. A cancelled execution keeps the observations made before cancellation. See [branch outcome coverage](conditional-testing.md#results).

## Browsing previous executions

1. Use **History filter — test suite or website**. **As run** uses the recorded suite identity. **Current** includes a batch if a recorded revision belongs to the selected suite today or the recorded suite ID matches, even with zero matching members. Standalone runs follow their own membership.
2. Compare the original verdict and passed count with the separately labelled current membership. A revision, rename or reassignment cannot turn a failed batch into a pass. Missing legacy member outcomes are unavailable. **Cancelled** identifies a confirmed stop. A late request cannot replace an already completed outcome.
3. Use **Previous** and **Next** to navigate **10 executions per page**. Each website has its own filtered pages.
4. Click **Open results** to reopen the original report without rerunning the test or contacting an AI model.
   - For a batch, the suite details show each member script and allow opening its per-step diagnostics, screenshot and trace when available.
   - For a single-script execution, the one-script result is opened directly.
5. Click **Refresh history** when needed. A running test does not automatically expand the history section.

There is **no separate Individual runs history list**. Every new single-script run and multi-script batch appears as an execution under its website test suite. Batch-member reports are **not double-counted**. Older completed single-run reports from before this UI change are also shown in the corresponding website's history using their recorded `baseURL`.

Previously recorded runs without a valid website URL remain accessible under **Older / unknown website**. Website history remains visible even if the approved test scripts were subsequently deleted.

## Run trends

Click **Show graphs** in History to see retained individual test runs by start date in your browser's time zone. Select a website and a seven- or 30-day window. The heatmap switches between passed and failed runs. Stacked bars and lines distinguish passes, assertion failures, execution errors and cancellations. Suite filters include the retained individual runs of a matching recorded batch. Retention limits can leave fewer individual runs than the batch denominator. Use **Inspect day** or select a heatmap day to reopen a run. Each retained suite member counts once. Suite summaries add no extra runs.

Replacing an approved ordinary test can remove its previous runs from History. Use **Save as new test** to keep the original and its run history.

## Delete All History

**Delete All History** (inside the expanded history section) permanently deletes **all website suites' execution histories**, including run reports, screenshots, traces and saved batch summaries. This is global, **not limited to the selected website**. The browser asks for explicit confirmation; the server also requires an exact deletion confirmation token.

Deletion:
- Does **not** delete approved test scripts in `generated/` or website-specific script folders
- Does **not** run any tests or make AI calls
- Is refused while an individual test, a suite batch, a selector preflight or another deletion is active
- Removes only recognized run-ID directories inside `run-results/` and the run-ID subdirectories under `run-results/suites/` (not unrelated local files or folders)
- Immediately invalidates the deleted execution reports and their old links; they remain absent after server restart

The operation cannot be undone. If a history artifact cannot be removed because of filesystem permissions, the endpoint returns an error; manually inspect the local output folder before retrying.

## Local storage and restart

The default review server stores approved scripts in `generated/` and execution artifacts in `run-results/`. A custom `outputDir` keeps both beneath that directory. Each completed run has `run-results/<run-id>/report.json`, optional `failure.png` / `trace.zip`, and a small `run-metadata.json` recording the originating website URL. Completed batch snapshots are in `run-results/suites/<suite-run-id>/report.json`.

The server recovers completed historical reports on startup, including prehistory reports without metadata and legacy URLs where possible. For bounded local memory use it loads the **latest 1,000 individual reports and 1,000 batch reports**; pagination displays 10 per website at a time. Files older than the loaded window stay on disk until explicitly deleted or manually cleaned.

An interrupted test is not treated as passed. Corrupted or invalid report JSON is skipped. Searching captured DOM text can refresh diagnostic suggestions on the live failed run. The expected and observed values stay intact. Approving a correction replaces the runnable script and retains the report as it stood at approval, unchanged at its original URL. The new run has its own report. Explicit history deletion still removes both. This operational history is not a tamper-proof audit log.

## Verification

Integration tests cover complete server restarts; website-filtered and ordered pagination over more than ten executions; site names and one-script/batch representation; absence of duplicate member rows; legacy unassigned history; direct result drilldown; rejected delete without confirmation; global delete with retention of approved test scripts and unrelated files; blocked deletion during execution; and empty history after restarting.
