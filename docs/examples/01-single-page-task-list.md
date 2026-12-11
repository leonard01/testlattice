# 01 — Single-page task list

**Environment:** Bundled · **Interface:** v0.3.7 · **Scope:** ordinary deterministic flow · **Last execution of this exact guide:** pending

## Goal

Add one task called `Release checklist` to the practice page, check the exact visible task count, approve the test, run it, and reopen its result.

## Before you start

Run `npm run start:demo` and open [TestLattice](http://127.0.0.1:3100/) and the [task list](http://127.0.0.1:3000/). A fresh test browser starts with zero tasks. Use unique flow and test names when repeating the tutorial.

## Walkthrough

1. Open **Discovery → Elements → Scan a single page**. Enter `http://127.0.0.1:3000/` and choose **Scan page**.
2. In Found elements, identify the Task textbox and Add button. Review their descriptions and available previews. Select and save them as `Task input` and `Add task`.
3. Open **Discovery → Flows**, select the scanned task-list page, open the editor and choose **New Flow**. Name it `Add task and verify`.
4. Add these steps, in order:

| Step | Target | Interaction | Value |
| --- | --- | --- | --- |
| 1 | Task input | Enter text | Release checklist |
| 2 | Add task | Click | — |
| 3 | Visible page text | Find text | 1 task, 0 completed |

5. Save the flow and select **Verify with test run**. Inspect all three step results.
6. In **New Test**, choose **Use saved flow**, enter the exact task-list Application URL, select the saved flow and name the test `Task list - add task`. Generate the draft, review the steps and exact expectation, approve and save.
7. In **Run Tests**, select the appropriate website group or suite and approved test. Run it, inspect Results and reopen the execution in **Reports → Test Execution History**.

## Expected result

Three authored steps pass; the explicit final assertion is `1 task, 0 completed`. The approved test and History refer to the same reviewed expectation. Verify the task name independently in the practice page when reviewing the outcome.

## Deliberate failure

Create a separate flow/test with expected text `2 tasks, 0 completed`. The first two actions should succeed and the final check should fail. Preserve the original approved passing test.

## If something differs

Confirm the URL, saved target identity, selected flow and fresh browser state. Review the actual text and scope; do not change an intended expectation merely to turn a failure green.

## Screenshots

Initial actual UI captures pending: 01A — saved elements; 01B — three-step Flow editor; 01C — Results and History. See [capture register](assets/README.md). Existing equivalent written tutorial: [main README](../../README.md#discovery-to-results-tutorial).
