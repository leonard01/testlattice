# Examples screenshot capture register

Only actual TestLattice UI captures belong here. Initial screenshots are pending; the written guides do not contain broken image placeholders or claim that mockups are current UI. Capture from the reviewed release candidate using a fresh workspace, synthetic values and the documented workflows.

## Capture plan

| ID | File to create after capture | Required view |
| --- | --- | --- |
| 01A | single-page/saved-elements.png | Task input and Add task saved |
| 01B | single-page/flow.png | Complete three-step flow |
| 01C | single-page/results-history.png | Approved execution result and matching History (two images if needed) |
| 02A | suite-pages/suggestions.png | New suite with linked-page suggestions |
| 02B | suite-pages/page-review.png | Suite pages, selected URL and element review |
| 02C | suite-pages/verified-arrival.png | Actual verified terminal arrival |
| 03A | composition/reusable-flows.png | Saved flow selection |
| 03B | composition/composed-flow.png | Two insertions, expanded steps and explicit assertion |
| 03C | composition/suite-results.png | Actual suite results and corresponding History |
| 03D | composition/revision-review.png | Dependent flow update choices |
| 03E | composition/transfer-review.png | Export or import manifest review |
| 04A | text-verification/assertion.png | Expanded Find text controls |
| 04B | text-verification/scoped-match.png | Tasks match and selected scope |
| 04C | text-verification/negative-result.png | Genuine failed assertion with evidence |
| 05A | delayed-controls/rescan.png | Rescan prefix and observation window |
| 05B | delayed-controls/new-control.png | Actual newly found control |
| 05C | delayed-controls/timing-result.png | Timing configuration and verification outcome |

## Capture and review rules

Use consistent readable desktop sizing, one documented theme, purposeful crops, no unrelated UI noise, no real credentials or private data. Keep status, page/suite context and relevant labels visible. A passing screenshot must show a real passing result; a failing example must show its real failure. Do not fabricate output or obscure limitations. Use concise alt text and relative Markdown image links in the corresponding walkthrough once files exist.

For each image record actual capture version/commit, date, example ID, viewport/theme, independent outcome evidence where relevant and review status. Actual screenshots may be retained through later releases if still accurate; review does not imply replacement. Check every changed capture and link before release. If external access prevents capturing a public example, record the blocker and consult the release review rather than presenting a substitute as that site's UI.

Initial exact guide execution and captures remain pending. The older [v0.3.0 demonstration](../../../README.md#watch-the-testlattice-v030-demo) is useful historical context, not a substitute for current screenshots.
