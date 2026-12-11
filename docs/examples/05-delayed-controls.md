# 05 — Delayed controls and Rescan

**Environment:** Bundled · **Interface:** v0.3.7 · **Scope:** dynamic element Discovery and execution waits · **Last execution of this exact guide:** pending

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

Initial actual UI captures pending: 05A — Rescan prefix and observation window; 05B — discovered Additional note; 05C — configured flow timing and verification. See [capture register](assets/README.md) and [README delayed-control tutorial](../../README.md#discover-controls-that-appear-after-a-step).
