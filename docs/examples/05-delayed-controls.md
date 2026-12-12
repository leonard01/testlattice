# 05 — Delayed controls and Rescan

**Environment:** Bundled · **Interface:** v0.3.8 development candidate · **Scope:** dynamic element Discovery and execution waits · **Candidate check:** 11 December 2026

## Goal

Discover a control that appears after an interaction, save it, then author a flow which waits for the intended control and enters the expected value.

## Before you start

Run the demo and open the [delayed Discovery fixture](http://127.0.0.1:3201/delayed-discovery).

## Walkthrough

1. In Discovery → Elements (Scan a single page), scan `http://127.0.0.1:3201/delayed-discovery`. Review and save **Reveal fields**.
2. Open Flows for that exact URL. Create a named flow and add Reveal fields → Click.
3. Choose **Rescan** after the relevant step, set the observation window to 5 seconds, review the prefix, then choose **Run and scan**. This opens a fresh browser and replays the selected prefix; it can repeat its effects.
4. Review the newly observed **Additional note** textbox, select and save it under that name. Confirm the selected control when prompted.
5. Add Additional note → Enter text with value `Discovery example`.
6. On Reveal fields, open **Wait for next step** and set the maximum wait to 5 seconds. Leave the following action's own target timeout at Default. Save and choose **Verify with test run**.
7. Inspect the step results. Independently check that the intended revealed field received the exact value in the run browser or applicable fixture evidence. Add a supported explicit verification when an appropriate visible outcome exists; do not confuse an action result with a verified assertion.

## Expected result

The reveal action runs once, the intended textbox becomes available and receives `Discovery example`. Verification proceeds when the reviewed control is ready. Rescan's observation window controls authoring; the maximum wait for the next step controls replay readiness and is not a fixed sleep.

## If something differs

Check the observation window, exact reviewed target, timing precedence and actual rendered state. If the control changes identity, review the new observation and save a distinct eligible identity rather than bypassing validation. Do not increase all timeouts to conceal an unrelated locator failure.

## Screenshots

The independent fixture observer saw Discovery example in Additional note during Verify and approved execution.

![One-click prefix and five-second observation window](assets/delayed-controls/rescan.png)

![Additional note discovered after the reveal](assets/delayed-controls/new-control.png)

![Five-second maximum wait on the reveal step](assets/delayed-controls/timing.png)

![Both steps passed in Verify](assets/delayed-controls/timing-result.png)
