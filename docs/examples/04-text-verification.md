# 04 — Text verification and search scope

**Environment:** Bundled · **Interface:** v0.3.8 development candidate · **Scope:** existing Find text and captured-area refinement · **Candidate check:** 11 December 2026

## Goal

Verify the exact text added to the Tasks area without accepting an occurrence of the same text in an unrelated area.

## Before you start

Start the demo. Open the [results-area fixture](http://127.0.0.1:3201/text-areas). Use only synthetic task text.

## Walkthrough

1. Scan the page in Discovery → Elements (Scan a single page). Review and save the **Task** field and **Add task** button.
2. Open Flows for that exact page and create a new flow. Enter `Review report` into Task and click Add task.
3. Add **Visible page text → Find text**. Enter exact Expected text `Review report`.
4. Choose **Refine search**. This replays the preceding actions in a fresh browser and may repeat their effects. Review the returned match areas.
5. Select **Tasks** for the exact match, then choose **Apply selected area**. To inspect the area first, enable capture before choosing Refine search and use **Preview area** if available. Confirm Search scope identifies the saved Tasks area. Save and select **Verify with test run**.
6. Inspect the expected text and actual verdict. Where needed use Review assertion to return to the editor. Approve and run a separate test from the verified flow if desired.

## Expected result

The expected exact text occurs in the reviewed Tasks scope. An occurrence elsewhere must not substitute for a missing Tasks match. A passing click is not itself verification.

## Deliberate failure

Save a separate copy with an incorrect expected value (for example `Review budget`) that is absent in the Tasks area. Keep the same reviewed scope and verify; the final assertion should fail. Check the actual observed evidence. If the fixture permits an outside-area-only match, also verify that an identical value in that other area does not satisfy the Tasks check.

## If something differs

Review the observed area, exact value and flow prefix. If capture is partial or no matching area can be reviewed, report the limitation rather than widening the scope silently.

## Screenshots

The scoped check passed in Tasks. The outside-area-only control case failed in Verify and approved execution.

![Expanded Find text step before applying the Tasks scope](assets/text-verification/assertion.png)

![Exact match in Tasks selected for review](assets/text-verification/scoped-match.png)

![Failed assertion when the matching text appeared only in Notifications](assets/text-verification/negative-result.png)

With preview capture enabled, the candidate can show the selected area before applying it.

![Tasks area preview from the matching observation](assets/text-verification/observed-preview.png)
