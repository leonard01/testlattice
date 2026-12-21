# Changelog

TestLattice is a pre-1.0 browser and API testing prototype. See the [public roadmap](ROADMAP.md) for future work.

## [0.5.0] — Deterministic API Testing POC

### Highlights

- Save and reopen named suites. Configure application, suite and operation policies, preview grouped changes and keep material review blockers visible.
- Choose a generation seed and budget up to 5,000. Review coverage and omissions separately. Five external specifications yielded 5,000 designs with 3,841 eligible for approval. Six separately authorised GETs passed their checks.
- Repeat one approved warehouse suite against normal and synthetic defect behaviour. All 1,000 cases passed the baseline. The changed fixture produced 847 passes and 153 failing cases.
- Protect sensitive response evidence in history and exports. Check the selected media type and report when body contents remain unverified.
- [Release notes and both annotated demonstrations](docs/releases/v0.5.0.md)

### Review and execution safeguards

- Block observations and execution for operation-bound requests with unavailable required access or omitted protected parameters. Keep unsupported response formats and unresolved references visible. An omitted optional input no longer inherits the constraints of an absent value.

- Separate declarations of security schemes from operation requirements. Retain supported documented checks, group outstanding decisions and require confirmation of unknown resource preconditions. Existing drafts and approvals stay on their original revisions.
- Honour History clicks during result filtering. Keep capture-bound GET copies inside the approved dependency and show the ordinary saved request once in the picker.
- See the [release notes and limitations](docs/releases/v0.5.0.md) and [offline acceptance checklist](docs/manual-testing/api-final.md).

### API workspace

- Import OpenAPI or Swagger, generate bounded deterministic suites, review assertions and explicitly approve and execute a selection.
- Compare contract warnings with actual verdicts. Review bulk decisions, edit individual cases, inspect historical results and author a local POST followed by a captured GET.
- Use fresh observation consent, dismiss expired previews and recover from denied or unpublished attempts. Public execution remains disabled by default.
- Keep the common sidebar, logo and appearance controls when opening API Testing. Read about current limits and future proposals from the landing page.
- Import an original Petstore snapshot or use listed live specifications. Inspect provenance and versioned JSON schemas. Generate fixed int32 boundary cases where explicit bounds are absent.
- With explicit consent, read a Petstore order or demonstrate bounded Authors reads and a simulated echo on Fake REST API. Scale tests stay on the controlled warehouse.

## [0.4.0] — Graphical test authoring and execution

### Added

- The experimental Visual Test Builder combines individual actions and verifications, reusable flows and reviewed page transitions. Insert nodes directly on a connection or branch.
- Structured IF branches support nesting, AND/OR groups and shared continuations. Reports show the selected path and observed branch outcomes for each revision.
- Switch between compatible standard and graphical views. Use transient Verify for a draft or a reviewed scope before approval.
- Save unfinished graphical drafts, recover local edits and approve fixed revisions for individual or mixed suite execution.

### Improved

- A compact header keeps **+ New Test** visible. Configure the starting page once on **Begin test**. An exact visible text check needs only the expected text. IF properties show the first observation before optional grouping controls.
- Find saved drafts by suite, reopen them and move eligible unapproved drafts. Verify flags outdated evidence after relevant edits.
- History preserves the original suite results across later edits and moves. Cancellation keeps completed observations. Correcting an ordinary test retains its prior report.

### Validation

The [full deterministic regression](https://github.com/leonard01/testlattice/actions/runs/50509876191) on [13a6219](https://github.com/leonard01/testlattice/commit/13a6219d978f839de77a0543b4704fb8b9d6414a) passed 482 unit and 634 browser and integration tests. All 1,116 passed with no failures, skips, blocked cases or retries. All eight previous failures passed after correcting report-retention expectations and test tracing ownership. Earlier independent UAT and Group 7 retesting covered the preceding implementation (57 passed, 3 partial, 0 failed). [Subsequent focused checks](https://github.com/leonard01/testlattice/actions/runs/50509341410) covered the final GUI, both stock outcomes and the eight corrections.

### Known limitations

Graphical authoring is experimental. The editors support different edits and credential-backed graphical flows remain restricted. Conditional evidence has limited screenshots and traces. Narrow screens, occasional repeated page selection and an isolated slow scoped Verify remain concerns. Use trusted applications and local synthetic data. Neither 95% website compatibility nor 95% functional testability has been demonstrated.

[Release guide](docs/releases/v0.4.0.md) · [Demonstration](https://github.com/leonard01/testlattice/releases/download/v0.4.0/TestLattice-v0.4.0-demo.webm)

## [0.3.10] — Suite pages and reviewed transitions

- Discovery starts with no suite selected. Search saved suites, organise exact page URLs across sites and review shared controls. Detaching pages or deleting a suite keeps saved assets retrievable.
- Browse suite flows, reuse saved steps and review page transitions at the step that leaves the page. Execution uses the approved definition.
- Discovery waits briefly for movement before observing protected controls. Unrelated colour or busy-state changes discard fewer previews. Some previews remain unavailable for privacy, stability or size reasons.
- Six smoke checks cover the core workflow. The complete deterministic inventory retains the other smoke cases. Release runs require candidate-specific approval.

One thing I wanted to improve in this release was the way previews behave on busy pages. A change elsewhere on the page was sometimes enough to lose a perfectly useful image. The aim is to keep a useful crop when its identity and privacy checks still hold, not to pretend a screenshot proves that a control will work.

The first full regression ran 604 browser cases in 12 minutes: 594 passed, with seven failures and three timeouts. All 423 unit tests and six core smoke checks passed. The ten failures also reproduced on selective hosted recheck. The subsequent corrected development candidate passed all ten affected cases, 14 related cases, six smoke checks and 45 targeted unit checks locally. This is selective evidence, not a new 604/604 full regression.

Use trusted, synthetic data on loopback. Partial scans, live navigation, long flows and intermittent verification remain limitations. No general compatibility guarantee.

## [0.3.9] — Reusable flows and text verification

Discovery → Flows can insert multiple saved flows beside ordinary steps, show their exact page and pinned revision, expand each subset independently and extract consecutive steps as a reusable flow. Copy and replacement are explicit. The experimental verification suggestions use reviewed page text. Accepting a suggestion sets the expected text.

**Local POC use only.** Use trusted applications, fixtures, workspace imports and synthetic data. Keep the reviewer on loopback. Sensitive production data, untrusted imports, public hosting and security-critical testing are outside the supported use of this release.

- The password-label caption correction was independently verified. Ordinary heading observation can still display text explicitly marked private.
- Verify and approved runs can time out or fail intermittently. Search navigation and progressive Rescan can miss a destination or return partial observations with controls that cannot be saved. Capture or execution of longer flows, including the 50-step case, remains unreliable.
- The locked runtime dependency Zod 3.25.76 has a high-severity availability advisory. The maintainer temporarily accepts this risk only within the local, trusted-input restrictions. [GitHub advisory](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5)
- Before the scoped correction, 532 of 571 browser cases passed on first attempt. Of the 39 failures, 28 passed on recheck and 11 failed again. After the correction, typecheck, build and all 438 unit tests passed. The impact regression recorded 15 passes and 13 failures across 28 executions of 26 distinct browser cases. The representative modular journey passed Verify and approved execution. The maintainer accepted the recorded limitations and waived repeating the full suite for the reviewed change.

## [0.3.8] — Flow authoring and compatibility

- Refine exact Find text assertions by reviewed area, with optional masked previews from the same observation.
- Show instance-specific Find text values in nested flow summaries, including empty-value warnings, while preserving saved source revisions.
- Search suite pages beside the element review. The saved-flow picker shows underlying steps and sequential page visits.
- Add steps in a compact editor and accept or dismiss a suggested click on a reviewed control. Destination shortcuts support explicit continuation or scanning, and execution reports observed new windows.
- List suggested clicks in saved order. When a saved link points to another suite page, choose a destination or explicitly stay on the current page before accepting a suggestion.
- Move Delete flow beside Save flow and Verify with test run. Popup diagnostics identify the reviewed page and omit submitted query values.
- Some placeholder and fragment links appear in Click suggestions. Verify rejects unsupported targets and skips dependent steps. Identical Books links in the breadcrumb and sidebar also remain ambiguous.
- Improve discovery of initialized form controls, preserve reviewed table pagination through redraws, and handle a briefly disabled button after the preceding action.


## [0.3.7] — Suite pages and reusable flows

- Create a suite from a starting page, review suggested links and choose which pages to add or scan. The active suite follows you through Discovery, Flows, execution and history.
- Insert a saved flow into a journey. Review where it runs, verify page transitions and choose which dependent flows receive subsequent edits.
- Export and import selected suites, flows and their dependencies for offline review. Previously approved tests and historical results keep their original definitions.
- Element previews can still be unavailable when a scan reports that the page changed. The affected elements remain available for review.

[Suite pages and flow walkthrough](docs/group-flows-and-transfer.md)

## [0.3.6] — Discovery groups and target review

- **URL Groups (experimental POC)** brings related pages into one Discovery workspace. Scan the group, select a URL above the full-width review tables and save selected controls in separate batches. Add URLs through the group editor and optionally scan only the new pages. Search and filters work across paginated results.
- **Element previews** offer an optional redacted crop with adjustable context. Discovery keeps the scan results available when an image cannot be safely retained.
- **Flow authoring** can select observed native dropdown options, review supported options that appear after a step, and reuse explicitly reviewed shared controls on related pages as an experimental feature.
- **Flow verification** improves native date and time target identification, reviewed navigation and exact text checks on larger pages. Longer reviewed same-origin journeys can include return visits within the flow budget.

Start with the [live websites and tested interactions guide](docs/live-site-examples.md). Preview availability varies with page layout and may be intermittent in URL Groups. Repeated saves were verified across URL Groups, including after reopening an existing catalogue.

## [0.3.5] — Named suites and Discovery reliability

- **Test Management** adds named suites. Create and rename a suite, move approved tests, and return tests to their website groups when you delete a suite.
- **New Test**, **Run Tests** and reporting use the same suite membership. Batches can include ordinary and saved-flow tests, each starting at its own approved URL.
- **History** and graphs distinguish current membership from the suite name and tests recorded at execution. Changes to membership preserve the original batch.
- **Discovery** supports separate saves from one scan. Flows show each saved element’s name and type. Destination scans use the same review controls as the initial scan.
- The deterministic runner handles more native-form and reviewed same-site transitions. Some reviewed switches and large-page text checks still hit compatibility limits.

Run `npm run start:demo` and open [TestLattice](http://127.0.0.1:3100/) to try [named suites](docs/website-test-suites.md) without AI.

## [0.3.4] — Reviewed multi-page Discovery

- **Switch page** lets an experimental Discovery flow follow reviewed same-origin destinations in one Chromium session. A flow can include up to six page visits, including return visits.
- **Review destination** checks where the preceding click leads without a scan. You can discover new controls on arrival or deliberately reuse a compatible control saved on another page of the same site. The editor shows both the execution page and the saved-control source.
- Compact step rows keep controls, Switch page settings, and Find text details available on demand. Verification, approved execution, and History retain the reviewed page sequence.
- Discovery prioritizes visible controls within its inventory cap, improves labels for ARIA checkboxes and repeated links, and supports explicit positional review for repeated native buttons in ordinary single-page flows.

Run `npm run start:demo` and open the [four-page practice site](http://127.0.0.1:3203/) to try the preview without AI. The documented limits on target identity, sensitive forms, frames, shadow DOM, and browser requests still apply. See [current limitations](README.md#limitations-and-known-gaps).

## [0.3.3] — Same-page Discovery and flow timing

- Discovery scans distinguish observed visibility, disabled and read-only state. **Use suggested name** fills a saved alias from the captured control description for review.
- **Rescan** replays a reviewed flow prefix in a fresh session and observes the same page for up to the selected window. Review newly observed controls, state changes and changed targets before saving. A changed target can be saved separately for use alongside the original.
- **Wait for next step** checks for the following step’s target or exact expected text and continues when ready. Set a maximum wait from the preceding action or set a target timeout on an individual action. Approved tests retain the timing reviewed at approval.
- **Verify with test run** lists outcomes in execution order and opens the first failure’s details. The flow editor groups replay help with its action and uses labelled icons for reordering and removing steps.

Try the bundled delayed-control example with `npm run start:demo`. Dynamic Rescan is an experimental authoring workflow for one exact page URL. [Walkthrough](README.md#discover-controls-that-appear-after-a-step)

## [0.3.2] — Find text and search scope

- **Find text** has a full-width editor with **Expected text**, **Search scope**, and an assertion summary. On narrow screens, the fields and observation controls stack.
- **Run preceding steps and find text** opens a fresh browser session and replays the steps before the selected assertion. The observation groups exact visible-text matches and shows counts within supported areas. You can apply the text, scope, or both, then save the flow explicitly.
- Verification and approved test results show the scope that ran and the evidence it recorded. **Review assertion** opens the corresponding step in the current flow editor. Historical results retain their original scope and evidence.

Discovery flows use one exact page URL. Search scope supports whole-page visible text, native headings and supported identifiable areas. Try text refinement with the bundled demo. [Walkthrough](README.md#refine-a-text-assertion)

## [0.3.1] — Discovery labels and authoring improvements

- **Found elements** shows observed labels, captions, and nearby context in **On the page**. Repeated descriptions are flagged. Descriptions are temporary and omit entered values.
- Selecting a scanned page opens its flow workspace. Use **Create/Edit Flows** beside the URL to open an address you entered. One working draft survives workspace navigation, with Save, Discard and Cancel when switching flows or pages.
- The numbered workflow follows the New Test journey. Run Tests precedes Existing Tests, and **Show graphs** opens the History charts.
- Required fields use ordinary borders before validation. Existing error messages use readable text, a theme-aware border, and an icon.
- **GroqCloud** is labelled experimental. Saved flows remain the default test-creation method.

Discovery flows and tests created from them continue to use one exact page URL. Dedicated authentication and advanced automatic learning are disabled. Replacing an approved ordinary test can remove its previous runs from History. Use **Save as new test** to keep the original and its run history.

Run `npm run start:demo` to try the bundled sites, then open the [local review app](http://127.0.0.1:3100/). See the [Discovery-to-Results tutorial](README.md#discovery-to-results-tutorial).

## [0.3.0] — TestLattice: Discovery and Reporting

TestLattice v0.3.0 establishes a deterministic way to discover application controls, build and verify reusable single-page flows, create approved executable tests, and investigate results. AI-assisted natural-language generation remains available as a separate authoring option.

**TestLattice is an actively developed proof of concept (POC), not a production-ready testing platform.** Each release is intended to expand supported functionality and improve reliability through development, feedback and regression testing. Current coverage is deliberately limited; successful tests on one site do not guarantee compatibility with other websites. The bundled test sites are the recommended starting point for evaluating the capabilities of the current release when used with TestLattice.

### Try the current capabilities

With Node.js 22+, install the dependencies and Chromium (`npm ci`, `npx playwright install chromium`), then run `npm run start:demo` from the repository root. Open TestLattice at [http://127.0.0.1:3100/](http://127.0.0.1:3100/) and try the bundled local sites:

| Bundled site | What to evaluate |
| --- | --- |
| [Task list](http://127.0.0.1:3000/) | Basic test creation, review, execution and results. The prewritten demonstration (Fixture) mode requires no AI key. |
| [Element discovery](http://127.0.0.1:3201/) and [manual flows](http://127.0.0.1:3201/flow) | Scan, save/name controls, build and verify same-page flows, and create approved tests. |
| [Native controls](http://127.0.0.1:3201/controls), [headings](http://127.0.0.1:3201/headings) and [results areas](http://127.0.0.1:3201/text-areas) | Explore supported interactions and scoped visible-text assertions. |
| [Capability laboratory](http://127.0.0.1:3202/) | Explore a wider range of browser controls and scenarios; not all lab features are supported by this release. |

These controlled examples give a practical indication of current functionality, not a guarantee of exhaustive control coverage or real-world reliability. The bundled authentication fixture is retained for development; dedicated Discovery authentication is disabled in v0.3. See the limitations below. Press Ctrl+C to stop the demo servers.

### Added and improved
- Independent, read-only single-page element discovery with persistent saved elements, editable names, scan history, explicit save and dependency protection.
- Ordered flow authoring, supported native interactions, flow verification, and reviewed test creation from saved flows without a model or API key.
- New Test defaults to **Use saved flow**. The editable instructions and file import appear when hosted AI is selected, and the prewritten demonstration can generate without a description.
- Exact visible text checks at a flow step (page, selected results area or native heading) and temporary post-action text observation.
- Live target identity and actionability checks. Changed, ambiguous or legacy unverified targets require explicit review, reselection and fresh test approval rather than silent replacement.
- Flow verification explains when a saved link leads to another page on the same site. Reviewed same-site navigation is planned for v0.3.3.
- Detailed run reports and suite failure triage, expected/observed evidence where recorded, offline HTML export, historical trends, pass/fail heatmap and History drilldown.
- TestLattice branding and a dark, light and system appearance selector across Discovery, authoring, Results and Reports.

### Known limitations — read before using Discovery and flows
- **Initial-state inventory, not full application discovery.** The scanner inspects a bounded rendering of one page (currently up to 2,000 DOM nodes and 200 supported controls). It may return supported controls already in the DOM that are hidden, disabled or read-only; these are observations, not proof that the control will become available or usable. Controls created only after an interaction (e.g. opening a modal or revealing a form) cannot be found by the initial scan if absent from the DOM. There is no general scan-after-flow-step authoring operation, automatic exploration or state graph in v0.3. Find new text captures bounded text after selected interactions, not a reusable control inventory. Dynamic Discovery is planned for v0.3.2.
- **Element naming and identification.** New controls have generic names such as button1 or textbox5. Users must identify and name intended controls themselves. Readable observed page labels/context are planned for v0.3.1. Repeated labels and changed DOM can require explicit review; no guaranteed automatic repair or locator identity across application changes. Legacy position-only records require review before execution.
- **Discovery URL and link restrictions.** Pages whose addresses contain query parameters (`?`) or fragments (`#`) cannot currently be used to save or recall elements, even when the page can be scanned. Use a supported HTTP(S) page address without credentials, query or fragment; do not strip a query/fragment if that changes the intended application state. For native link execution in saved Discovery flows, the destination must remain the exact saved page address; links that navigate elsewhere, open another window or download a file are not supported by that flow contract.
- **Single-page testing only in Discovery.** Flow verification and approved tests created from saved Discovery flows in v0.3.0 operate on one exact page URL, not an entire website. Clicking a button, link or other control that navigates to a subpage (e.g. `/catalog` → `/catalog/details`) is unsupported in v0.3.0, even on the same origin. The interaction fails or is blocked and later steps are not executed. Reloads, popups and downloads are also restricted. Users may scan supported subpages individually and create separate single-page flows, but cannot chain these into one multi-page Discovery test. Reviewed terminal same-origin navigation is planned for v0.3.3; composition across pages is planned for v0.4.0. This limitation applies to saved Discovery flows and tests derived from them; ordinary reviewed tests use their own existing navigation contract. Component extraction/composition, reusable parameters, graphical flow construction, runtime variables, conditional branching and dynamic assertions are later work. No arbitrary script execution.
- **Supported interactions are deliberately bounded.** Ordinary buttons/links, eligible textboxes and checkboxes, supported native radio, single-select dropdown (exact unique enabled option label), number, range, date, time, colour, disclosure and checkbox-backed switch variants are covered by specific contracts. Custom comboboxes, virtualized lists, rich interactions, frames and shadow DOM are not comprehensively supported. File attachment is limited to a bundled sample on the local prototype fixture. A control being discovered does not establish that every interaction is supported. Sensitive/credential forms are restricted in ordinary Discovery.
- **Assertions and evidence.** Discovery Find text verifies exact visible text within the chosen scope; a blank expectation is an observation, not an approved executable assertion. It does not establish backend correctness or full requirement coverage. General saved-element visibility assertions and broader dynamic/control-state checks remain backlog. Reports display evidence that was actually recorded; screenshots/traces may be unavailable on some execution paths (including flow verification/flow-derived paths). Full per-step screenshot timeline and AI audit are not implemented. History reflects retained local records, not a tamper-proof audit log; exports contain only approved shareable evidence.
- **Memory and authentication.** Advanced automatic learning, memory-based retrieval/generation/recovery, guided discovery and dedicated credential/authentication workflows remain disabled in the default shipped workspace. Saved elements, flows, ordinary generation and current-run diagnostics remain available; the old login-before-shopping heuristic is not restored. Preserved experimental code/data are not released functionality.
- **AI remains nondeterministic.** Generated steps, locators and expectations require human review; schema-valid output or passing execution alone does not prove intended coverage. Generation/regeneration is not a general later-state discovery engine. Hosted provider limits/errors apply; fixture/mocked deterministic CI cannot establish arbitrary-site or live-model reliability. No guarantee of generation success.
- **Environment and platform.** Local Playwright/Chromium browser-testing prototype, not a hosted multi-user QA service. Suite execution is serial; no dedicated API/mobile/load testing. Protected sites may block automation; no CAPTCHA or access-control bypass. Use authorised synthetic test environments and reviewed data, particularly for interactions with side effects.

### Verification

The deterministic release checks passed 424 unit tests, 15 smoke tests and 431 browser and runner tests. Manual acceptance was completed before publication.

## [0.2.0] — Browser testing prototype

### Added
- **Incremental AI reinterpretation:** Replace one selected test step, or that step and all following steps, with a reviewed AI-generated patch. Preserve approvals and IDs outside the changed range; require human approval of replacement steps.
- **Resumable working drafts:** Save incomplete reviews independently of runnable tests, reopen drafts after restarting, and retain original versus amended instructions.
- **Existing-test editing:** Reopen saved tests, explicitly save changes or save a separate test without silently modifying an approved script.
- **Application-memory proof of concept:** For each website origin, derive limited evidence from fully passed approved shopping workflows that logged in first. Offer an optional, unverified login-prerequisite suggestion; do not store credentials or raw DOM in this memory.
- **Help and configuration onboarding:** Prominent Help dialog; tracked `.env.example`, GroqCloud key instructions and link to https://console.groq.com/keys.

### Improved
- **Run Tests usability:** Side-by-side suite/test selection, selected-suite filtering, and step timeout controls (5, 10, or 15 seconds).
- **Saved-test website selection:** After approving and saving a JSON test, Run Tests now selects the script's persisted website suite and matching execution URL instead of retaining the previously selected site.
- **Generation/review clarity:** Readiness and progress messaging, explicit required fields, active URL source highlighting, and clearer failed-generation handling that avoids saving stale draft steps.
- **Draft generation diagnostics:** Review initial-page HTTP/load evidence, allowed/blocked cross-origin resource counts and validated generated JSON. Advisory warnings identify unexpected error-page assertions and missing quoted requirement values before approval.
- **Real-website compatibility:** Permit public HTTPS GET/HEAD subresources (such as CDN scripts, styles and read-only API responses) during initial inspection and Playwright execution; continue blocking cross-origin navigation, third-party unsafe methods, IP literals and obvious local hosts. This does not bypass site-specific anti-bot restrictions or genuine website errors.
- **Blocked-site fail-closed generation:** When the inspected website returns HTTP 4xx/5xx, stop before contacting the AI model and show the upstream status/resource diagnostics. Never offer a synthetic test that treats an access-denied/error page as successful application behaviour.
- **403 error guidance:** Highlight that website security may be blocking automation, while explicitly noting that HTTP 403 can also mean missing login, access permissions or network restrictions; suggest contacting the test-environment owner.
- **Search-result assertion correctness:** When a tester asks to validate returned search results, scope the expected text to identifiable result cards rather than the search field, heading, navigation or whole page. Fail safely if no matching result card is found; preserve the scope in review UI, preflight and Playwright export.
- **Search submission correctness:** For one explicitly quoted search query, if the AI mistakenly proposes pressing Enter on an identifiable search input without first typing the query, add a separate human-reviewable Fill action and clarify the submit step description. Avoid inventing queries or changing unrelated Enter actions.
- **Regression coverage and stability:** Automated validation of new workflows and safer HTTP test-server cleanup.

### Known limitations
- AI step generation can be non-deterministic. Incremental regeneration uses an **initial** page snapshot rather than replaying the already-approved prefix to observe later page state.
- Per-website memory is deliberately narrow, based only on qualifying login-then-shopping observations; it does not discover or store credentials, retrieve arbitrary past tests, or prove login is mandatory.
- The primary browser execution engine is Playwright/Chromium; framework-neutral JSON definitions are not a second framework-free runner.
- Real-model GroqCloud quality and arbitrary-site success are not guaranteed by fixture/mocked CI tests. GroqCloud usage limits apply.
- Inferred login prerequisites and credential values are **not verified**: reviewers must confirm authorised test credentials before approving generated authentication steps.
- General AND/NOT assertions, independent multi-term search predicates and same-site duplicate-name rejection are tracked for v0.3.

### Verification
- **Maintainer's manual functional acceptance completed 23 November 2026.**
- Release validation passed smoke tests, browser regression, type-check, build and unit validation.
- Automated CI uses controlled fixtures/mocks and does not establish hosted GroqCloud quality. The project is a local prototype with human-reviewed tests, not a production-ready autonomous QA platform.
- Publication of the `v0.2.0` tag and GitHub release is a separate maintainer action. No published release is implied by this changelog.

## v0.1 baseline

Initial working prototype covering plain-English test generation, explicit human approval, validated JSON scripts, website suites, Playwright execution, diagnostics and repairs, execution history, traceability and portable Playwright export. Exact published versions are tracked at [GitHub Releases](https://github.com/leonard01/testlattice/releases).
