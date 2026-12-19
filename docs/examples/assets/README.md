# Examples screenshot capture register

## v0.4.0 · 19 December 2026

[Graphical stock example](../06-graphical-stock.md) and README use [real Chromium captures](https://github.com/leonard01/testlattice/actions/runs/50509341410) from `13a6219`. The insertion menu in [insert.png](graphical/insert.png) identifies the TRUE connection. [approved.png](graphical/approved.png) shows the saved revision, selected observation, common continuation and header. Both use a disposable synthetic shop with a dynamic loopback port. Older examples retain their original capture dates.

## Earlier examples

The bundled examples and the public Books walkthrough were captured on 11 December 2026 in fresh Chromium sessions using the v0.3.8 authoring candidate, the default dark theme and a 1440 × 1000 viewport. The images show crops of the relevant controls or execution results. The local sessions used synthetic values and the running review server.

## Capture plan

| ID | Capture path | Required view |
| --- | --- | --- |
| 01A | single-page/saved-elements.png | Task input and Add task saved |
| 01B | single-page/flow.png | Complete three-step flow |
| 01C | single-page/results-history.png | Approved execution result and matching History (two images if needed) |
| 02A | suite-pages/suggestions.png | New suite with linked-page suggestions |
| 02B | suite-pages/page-review.png | Suite pages, selected URL and element review |
| 02C | suite-pages/verified-arrival.png | Actual verified terminal arrival |
| 03A | composition/reusable-flows.png | Saved flow selection |
| 03B | composition/composed-flow.png | Two insertions, expanded steps and explicit assertion |
| 03C | composition/suite-results.png and composition/history.png | Both approved tests passed and the matching History entry showed 2 / 2 |
| 03D | composition/revision-review.png | Dependent flow update choices |
| 03E | composition/transfer-review.png | Export or import manifest review |
| 04A | text-verification/assertion.png | Expanded Find text controls |
| 04B | text-verification/scoped-match.png | Tasks match and selected scope |
| 04C | text-verification/negative-result.png | Genuine failed assertion with evidence |
| 04D | text-verification/suggestions.png | Optional refreshed candidate and explicit acceptance |
| 05A | delayed-controls/rescan.png | Rescan prefix and observation window |
| 05B | delayed-controls/new-control.png | Actual newly found control |
| 05C | delayed-controls/timing-result.png | Timing configuration and verification outcome |

## v0.3.9 candidate updates · 12 December 2026

03B was recaptured from the Books walkthrough on 1879733 after direct insertion of both saved flows. 04D is a fresh local Chromium capture of the changed heading at the authored position. 04A documents the v0.3.8 exact-text and scope controls. The current editor also includes the optional scan shown in 04D. The remaining captures retain their original provenance below.

## Capture and review rules

Use consistent readable desktop sizing, one documented theme, purposeful crops, no unrelated UI noise, no real credentials or private data. Keep status, page/suite context and relevant labels visible. A passing screenshot must show a real passing result; a failing example must show its real failure. Do not fabricate output or obscure limitations. Use concise alt text and relative Markdown image links in the corresponding walkthrough once files exist.

For each image record actual capture version/commit, date, example ID, viewport/theme, independent outcome evidence where relevant and review status. Actual screenshots may be retained through later releases if still accurate; review does not imply replacement. Check every changed capture and link before release. If external access prevents capturing a public example, record the blocker and consult the release review rather than presenting a substitute as that site's UI.

Bundled captures used the application at f49fdbd plus the authoring changes included in e4f78ba. The four bundled examples have been checked against their captured UI. The public Books captures (03A–03E) came from a complete UI run on candidate runtime 65a5797. Both approved tests passed, the separately saved wrong UPC failed verification, and the composed test was reviewed and approved in a fresh workspace after import. The [v0.3.0 demonstration](../../../README.md#watch-the-testlattice-v030-demo) is retained for historical context.
