# Product roadmap

> **Roadmap synchronization policy (12 December 2026):** The public `leonard01/testlattice` and private `leonard01/testlattice-development` roadmaps must contain the same planned features, versions and priorities. When updating this roadmap, update the matching `ROADMAP.md` in both repositories in the same change, compare their contents and verify parity. Publishing roadmap changes is documentation only and does not authorize merging code or shipping unreleased features. The development release branch is the working source while a release is in progress; keep the corresponding public `main` roadmap synchronized. Do not conflate roadmap status with already-published software.

## v0.3.9 release disposition — 15 December 2026

The maintainer authorised v0.3.9 for local, trusted-input POC use with synthetic data and recorded limitations. Publication is subject to the required public release gate. After publication, begin regression inventory and baselining, then foundational test annotation and human review, deterministic orchestration improvements, and controlled fault-injection validation. Continue this work alongside the planned UI and graphical-builder releases.

## Maintainer-approved release split — 14 December 2026

- **v0.3.10 — UI overhaul:** separate release after v0.3.9. Shared shell, responsive layouts and light/dark/system themes; approved visual refinements to Elements, Flows, New Test and Existing Tests; remaining screens individually reviewed. Consistent timing presentation and bounded contextual help for existing screens. Preserve existing functionality, data and execution semantics. Validate existing user journeys and obtain independent acceptance before release.
- **v0.4.0 — Graphical test builder:** build on released v0.3.10 and its validated shared controls. Sequential graphical composition, existing canonical test/flow interoperability, reusable flow extraction, reviewed deterministic execution and existing reporting. Builder-specific help and timing UI reuse. Retain the existing website/functionality compatibility milestone. Consider future extensibility in architecture, not additional feature scope.
- **Deferred:** consolidation of Flows, New Test and Run Tests is a separate later investigation; no new authoring functionality in the New Test redesign. Wider page visualisation and advanced timing automation remain separate.
- **Incremental testing maturity:** begin proportionate inventory and human review of foundational annotated tests during v0.3.10; extend lifecycle coverage, test effectiveness and fault-injection practices over subsequent releases. Existing release gates and independent acceptance remain; do not make the complete QA overhaul a prerequisite for the UI release.

This latest allocation supersedes older combined v0.4.0 visual-overhaul scheduling below. No change to v0.3.9 scope or publication authority.

## Future major capability milestone — Test Effectiveness (version unassigned, 14 December 2026)

**Planned, not released.** Validate the tests themselves through requirement-linked planned failures, controlled fault injection and reproducible chaos-style campaigns. A passing regression is not sufficient evidence that its tests can detect incorrect behaviour.

- Map independently testable requirements to human-reviewed baseline journeys, stable test references and at least one meaningful planned fault where feasible; explicitly identify exceptions and coverage gaps. Challenge critical steps at initial acceptance and after material changes; parameterize reviewed test modules and periodically sample their derivatives rather than exhaustively mutate every variation.
- **Requirements & Fault Plan:** review requirement/test links, intended faults, injection points and expected detection; expand individual journey steps for targeted configuration. **Run Test Effectiveness:** choose planned faults, critical steps or seeded random sampling of a suite, review the exact campaign before execution. **Effectiveness Report:** show baseline regression separately from detected, survived, inconclusive, invalid/not-applied and untested faults; retain evidence, seed, revision and replay manifest.
- Begin with a small internal proof of concept for controlled failures in persistence, retrieval, composition, assertions and snapshot integrity. Follow with a bounded deterministic product preview, feedback and a later capability milestone. Predefined faults first; seeded sampling next; optional AI suggestions only after effectiveness and safety validation. Exact versions follow sizing and dependency review.
- Keep baseline expectations and approved test snapshots immutable, use isolated authorized disposable environments, initially one fault per run, and confirm actual injection and intended detection independently. Distinguish test expectation mutations, browser/interaction faults, application/service mutations and checker-only challenges. No arbitrary destructive actions or unsupported external-site mutations.
- Report detection among valid applied faults, raw counts and exclusions with reasons; an unrelated failure is not detection, and a surviving fault exposes a test gap. This is not a claim of universal defect detection. Retain human review, periodic manual sampling and exploratory testing.
- Coordinate with requirement traceability, manual recording, seeded fixture generation, controlled chaos exploration, static test-quality review and Defect Assistant; reuse deterministic execution and evidence infrastructure.

This is an approved future design direction, not an expansion of current numbered release allocations or permission to implement or publish software.

## Future major capability milestone — Defect Assistant (version unassigned, 13 December 2026)

**Planned, not released.** Extend TestLattice beyond test authoring and execution into intelligent defect reporting, reproduction, diagnosis and regression generation. The goal is to reduce the technical input required from testers, developers and non-technical stakeholders throughout the defect lifecycle.

- Generate clear, editable reproduction reports from failed tests or brief natural-language defect descriptions, using saved flows, reviewed navigation, application knowledge and actual execution evidence. Distinguish reported symptoms, inferred steps and verified outcomes.
- With explicit authorisation, attempt deterministic reproduction and collect redacted diagnostic evidence: browser exceptions, console errors, available stack traces, network failures, screenshots and relevant state changes.
- Offer optional AI investigation of the evidence and, with separately authorised source access, suggested causes, fixes and regression checks. Clearly separate hypotheses from established facts; no automatic application code changes or external disclosure.
- Provide audience-appropriate reports, export and later issue-tracker integrations; preserve reusable reproduction flows for retesting and permanent regression coverage.
- Follow the preview → feedback → major capability milestone strategy: first a bounded deterministic failed-test reporting POC, then diagnostic evidence, description-based reproduction and optional AI diagnosis. Exact POC and major release versions remain unassigned pending dependency review and sizing. Application knowledge, shared deterministic execution and evidence capture are enabling workstreams.

This is a distinct major product direction, not an expansion of v0.3.9 or v0.4.0. No implementation or publication of software is implied by this roadmap entry.

## Product strategy — evidence-based suggestions (12 December 2026)

**Suggestions are a core differentiator, not just Flow editor convenience.** The long-term experience should help testers identify *what to test*, show *why* a candidate action, verification or reusable sequence is relevant, and convert approved choices into deterministic flows and tests. A suggestion is always advisory, traceable to reviewed page/state or test evidence, optional and non-mutating until explicit user acceptance. Read [strategy and cross-ticket acceptance #295](https://github.com/leonard01/testlattice-development/issues/295).

| Phase | Evidence-based suggestion capability | Owning tickets |
| --- | --- | --- |
| v0.3.8 (existing bounded POC) | Saved Click suggestions, selected-page context and deterministic destination continuation; preserve saved-order ranking and avoid source-page suggestions after a pending navigation | #281, #237 |
| v0.3.9 (high-priority fix + approved POCs; target 13 Dec 2026) | **First:** #298 align saved/suggested Click eligibility with deterministic Verify, including fragment-only and scripted anchors, without relaxing navigation or identity safeguards. **Then:** #285 modular-flow discoverability and #293 bounded verification-text suggestions with explicit observation | #298 first; #285, #293 remain scoped |
| Post-v0.3.9 (design approved, version unassigned) | Advanced observation controls: Manual / selected action types / every step; lightweight versus full rescan; individual step Inherit/Always/Never. Automatic observations only in an expressly started session and only after independent sizing | #297 |
| Post-v0.4.0 (size independently) | Deterministic multi-step flow/test draft candidates from safe DOM relationships and page transitions, no implied expected outcomes | #238 |
| Subsequent increments (unassigned) | Missing assertions and negative test suggestions; suite coverage/change analysis; suggest extracting meaningful verified sequences into reusable flows | #155, #188, #277 |
| After stable GUI and core deterministic capabilities (unassigned) | Optional AI Review for scenario ideas, coverage critique and failure interpretation, always advisory; separately decide what existing AI generation to retain/remove | #295 |

**Release guardrails:** do not enlarge the current v0.3.8, v0.3.9, v0.4.0, v0.4.1 or v0.4.2 allocations by invoking this strategy. Preserve verified page/suite context, privacy limits, exact assertions and immutable approved snapshots; no automatic AI execution, hidden scan/replay or invented requirements. Measure suggestion relevance, false positives, acceptance/dismissal and time to an independently verifiable test before adding ranking sophistication. User-facing proposals must distinguish observed evidence from heuristics and inferred intent. The reviewer can explicitly choose no suggestion when evidence is inadequate.

## v0.3.8 · Deterministic authoring and compatibility — approved scope (11 December 2026)

Designated private release branch: `codex/v0.3.8-authoring-compatibility`. [Implementation handover](docs/handover/v0.3.8-authoring-compatibility.md) · [Design](docs/design/v0.3.8-authoring.md) · [Focused acceptance](docs/manual-testing/v0.3.8-release-acceptance.md).

| Work | Issues |
| --- | --- |
| Text verification refinement and optional same-observation preview | #178 |
| Compact Flow controls and collapse-all on Add step | #280, #284 |
| Suite page selector and saved-flow counts | #282, #283 |
| Inline suggested action POC | #281 |
| Destination authoring shortcuts and new-tab reporting only | #237 (v0.3.8 portions) |
| Repeated-link identity | #222 investigation-first |
| Startup allowance retest and bounded supported-control fixes | #279, #287, #266, #264, #288 |
| Documentation/examples review gate | #290 |

Retest before coding. Avoid large architectural changes without review. Full regression only on explicit request; release approval separate. Keep continuous live-site QA (#195/#228/#286) independent of sprint allocation. The dual 95% benchmark remains a v0.4.0 gate, not achieved or required for this increment.

## Forward plan (separate from v0.3.8)

- **v0.3.9 priority and approved scope — target 13 December 2026:** **#298 HIGH PRIORITY FIRST**, correcting the mismatch where saved/advertised/suggested fragment or JavaScript-backed Click controls are rejected by the deterministic runner. Use a shared eligible-target contract across Discovery and both Flow editors, preserving strict safety; independently retest original public examples and positive/negative fixtures. The maintainer accepts #298 as a known v0.3.8 limitation so the prior release can proceed, not as fixed. Then #285 modular-flow discoverability and #293 small optional verification-text suggestion POC remain planned: bounded prominent text, user-authorised **Scan for updated suggestions**, and lightweight before/after text observation. Default manual, no hidden replay. Size #293 first; do not sacrifice correction quality to meet the next-day release target. Advanced observation settings #297 remain a separately sized later increment; no new AI or GUI builder.
- **v0.3.10:** approved application-wide UI overhaul; existing functionality preserved and independently validated (#331).
- **v0.4.0:** basic graphical test builder and dependable composition on the released v0.3.10 foundation; #164 and #231 benchmark.
- **v0.4.1 — approved planning allocation:** incremental Find text comparison operators under #276: includes/contains, does not contain, starts with, ends with, configurable case sensitivity and bounded pattern/regex matching, preserving current exact-text defaults, scoped source and negative-check integrity. Design/acceptance and sizing before implementation.
- **v0.4.2 — approved planning allocation:** #273 deterministic multi-condition Verify outcome with AND / OR / NOT and optional nested groups, target-aware checks for visibility, field value and count; #274 action-linked verification using the same editor/evaluator and separate action/check outcomes. Start with current-state verification. No temporal/THEN editor in the first increment. Size before coding.
- **Later v0.4.x — sequencing unassigned:** #276 advanced colour, dimensions, relative position, DOM/collection properties, and #275 baseline/temporal checks (Changes by, Once ready, Remains true, state sequences), delivered in small independent increments. Keep no silent assertion changes.
- **Early v0.4.x recorder #63** remains planned after composition stabilises, but its previous v0.4.2 candidate is **superseded by the approved verification allocation**; choose a non-conflicting sub-release after sizing, not silently cancelled or assumed complete. Future integrated recorder #289 stays separate.
- #277 suggestion/extraction work and #181/#80 editing/version history remain separately scheduled. These allocations do not expand v0.3.8 or v0.3.9.

## v0.3.7 · Portability and reusable flows

Plan #242 offline import/export and #255 group-scoped reusable flows. Bring the ordinary cross-page authoring and Verify behaviour from #237 into this increment. Broader runtime recovery and visual composition remain on the v0.4.0 roadmap. See the [Codex handover and acceptance cases](docs/handover/v0.3.7-flow-components.md).

## v0.3.6 publication held — 10 December 2026

Discovery groups, optional element previews and the compatibility increment were published on 10 December. The GitHub Release was removed at the maintainer's request pending an additional URL Groups change. The allocations below retain the original planning decisions and acceptance history. The independent 95/95 compatibility benchmark remains a separate future QA effort under [#249](https://github.com/leonard01/testlattice-development/issues/249).

## v0.3.6 corrective preview scope — #257 (9 December 2026)

Maintainer enabled capture but reports failure. The #256 implementation recorded 87 controls and zero eligible previews on Demo Web Shop Books; exact rejection cause remains unconfirmed. [#257](https://github.com/leonard01/testlattice-development/issues/257) is a high-priority current-release correction: instrument precise safe capture diagnostics first; tolerate unrelated DOM/animation changes and mask unrelated unsupported regions only when privacy and same-observation target identity/geometry are established; use measured bounded capture/settling limits and active-review lifetime within memory/privacy budgets. Preserve one sanitized screenshot per eligible observation and lazy cropping; default 64 CSS px context, user-adjustable 0–256 px with local preference, clamp at image edges, no additional site requests. See [corrective handover](docs/handover/v0.3.6-preview-capture-correction.md). Require actual public-site UI acceptance, not fixture-only evidence. Keep #256 open until acceptance; coordinate row layout #251/#254; #253 blocker retains priority. No identity/safety relaxation or publication authority.


## v0.3.6 maintainer-approved addition — visual element previews (#256), 9 December 2026

One bounded scan-time screenshot per eligible page/state observation; use same-observation target bounds to crop and highlight an element only when the user requests Preview. No per-element screenshot loop, no new site request for preview, no image-based identity override. Apply ordinary/group Elements; reuse for eligible Flow observations and safe saved previews where feasible. Mask or suppress sensitive imagery before retaining it, keep screenshots local and transient, respect active-review lifecycle and page-specific scopes, measure overhead and ensure failure never blocks scan/save. Hidden/off-capture or unreliable target previews must explicitly be unavailable. [Issue #256](https://github.com/leonard01/testlattice-development/issues/256) · [Implementation handover](docs/handover/v0.3.6-element-previews.md). Coordinate #251/#254 and prioritize #253 release blocker; paused position replacement remains paused. No publication authority.


## Discovery maturity — maintainer direction, 9 December 2026

[#249](https://github.com/leonard01/testlattice-development/issues/249) is the v0.3.6 overarching Discovery objective: at least 95% of eligible independent sites must each achieve at least 95% of independently inventoried eligible interaction scenarios, through actual deterministic Discovery authoring and verified execution. Bring the Discovery-specific objective forward; retain #231 for v0.4.0. Baseline and size first; no claim of achieved compatibility. Existing eleven v0.3.6 allocations remain. Prioritize generalized discovery, identity, interaction, navigation/state and assertion gaps over site-specific patches or substantial component development. If the objective cannot be achieved within v0.3.6, present evidence and focused follow-up increments for explicit maintainer decision; do not silently waive the objective. Read [Discovery maturity handover](docs/handover/discovery-maturity-95-95.md) for measurement, priorities and completion. No publication authority.


## Maintainer-approved v0.3.6 — Discovery and compatibility (9 December 2026)

v0.3.5 is published. The maintainer approved the complete proposed v0.3.6 scope below. All eleven issues are allocated to this release, not merely backlog suggestions. Work on private `codex/v0.3.6-discovery-compatibility` from `b5415540198e3d6f75aa2c4cd548db97cfca73f5`. See [implementation handover](docs/handover/v0.3.6-discovery-compatibility.md). No merge or publication authority.

| Ticket | Deliverable |
| --- | --- |
| #233 | Named URL Groups, bounded bulk scanning and page-specific review/save |
| #234 | Native dropdown option capture and authoring picker |
| #226 | Large-page inventory and safe target identity recovery |
| #213 | Remove the independent six-page ceiling on finite reviewed journeys |
| #241 | Small shared-element POC with reviewed page-specific bindings |
| #228 | Dedicated opt-in live-site compatibility runner and initial compact fixed subset |
| #245 | Fix false reviewed-switch failure after reaching exact destination |
| #246 | Bounded scoped Find text recovery on large pages |
| #225 | Retest styled/native controls; fix confirmed eligible remaining gaps |
| #232 | Retest unlabelled dropdowns; fix remaining safe identity gap |
| #244 | Investigate and correct confirmed readiness/obstruction gap |

Retest historical cases before implementing fixes; distinguish product, harness and environment limitations. Preserve explicit review, credential protections, exact destinations, safe identity, deterministic execution and approved snapshots. Full release regression, original live repros, fresh-site exploratory testing, manual acceptance and release disposition required. The final compact live suite selection follows broad pool coverage; #231 independently measures the dual 95% goals for v0.4.0.

The separately proposed v0.3.7 import/export (#242), v0.3.8 safe individual test editing (#181/#80) and final v0.3.x visual composition preview (#164) remain separate proposed allocations, not part of v0.3.6. Other pre-v0.4 compatibility tickets remain tracked, not silently added to this increment.


## Maintainer disposition — v0.3.4 and pre-v0.4 compatibility, 8 December 2026

The remaining independently observed capability gaps are accepted as documented non-blocking limitations of v0.3.4, not as verified functional passes. Full deterministic CI on a18488a passed. Final external evidence and incomplete cases remain in the [live QA handover](docs/handover/v0.3.4-live-site-findings.md). Publication remains a separate explicit decision.

Allocate the remaining compatibility work to the pre-v0.4.x incremental workstream (exact 0.3.x sub-release after sizing). Prioritize #221 scripted anchors, #222 same-destination ambiguity/contextual identity, #223/#232 unlabelled native fields, #225 styled native controls and safe mixed-form policy, #226 bounded inventory completeness, #229 SPA request/rendering compatibility, and #228 standalone live-site suite. Size #213 and remaining iframe, shadow DOM, origin and authorized authentication scope independently; preserve protections and do not infer authority to remove them. Keep planned v0.3.5 suite-first Test Management unchanged. The dedicated suite plus #231's ≥95% eligible-site and ≥95% functional-testability gates remain mandatory for v0.4.0; no exclusions of internal tool limitations. No blanket redesign, credentials or publication authority.

## Maintainer decision — live compatibility release gates, 8 December 2026

**v0.3.4:** resolve the outstanding live-site findings (#221–#227, #229–#230), retest the affected original cases, then conduct one final batch using previously untested independent sites. Complete #211, final deterministic regression and explicit release review. New substantive blockers require disposition; no publication approval implied.

**v0.4.0:** in addition to the accepted composition milestone #164, require at least **95% website compatibility and 95% functional testability** across an independently defined eligible website benchmark. Genuine external security/authorization restrictions may be excluded with evidence; product limitations do not become exclusions. [Release gate #231](https://github.com/leonard01/testlattice-development/issues/231) defines proposed measurement and holdout protocol for review. [Dedicated suite #228](https://github.com/leonard01/testlattice-development/issues/228) provides the evidence. No claim that either target is achieved today; no change to published versions or automatic release authority.

## v0.3.4 final UI refinement

v0.3.4 includes compact aligned Flows summaries and page-specific review recovery (#214), fresh saved-control pickers (#212), and reviewed return visits to earlier pages. The six-visit limit remains in effect. #213 tracks sizing of a future limit change. [Flows layout handover](docs/handover/v0.3.4-flows-layout-refinement.md)

## v0.3.5 candidate — named suites

Suite-first Test Management (#134) is implemented on the private candidate. New Test, Run Tests and reporting share the saved membership catalogue. Each approved test retains its exact execution URL, and completed batches retain their original suite name and members. [Design](docs/design/test-management.md) · [Manual acceptance](docs/manual-testing/v0.3.5-release-acceptance.md)

Individual test editing/versioning (#181/#80) follows in a separately sized increment. The reviewed-destination and large-page Find text gaps remain tracked for release review. [#245](https://github.com/leonard01/testlattice-development/issues/245) · [#246](https://github.com/leonard01/testlattice-development/issues/246)

## v0.3.4 step editor scope addition — 7 December 2026

[#205](https://github.com/leonard01/testlattice-development/issues/205) will implement a uniform compact collapsible row for all supported Flows steps, including Switch page and Find text, with essential summaries, on-demand details and shared management controls. [Implementation handover](docs/handover/v0.3.4-collapsible-flow-steps.md). This is an approved release deliverable, not yet implemented. Wider redesign remains separate.

## v0.3.4 completion priority — approved 7 December 2026

Complete the integrated Switch page preview's acceptance, then #197 bounded repeated-control targeting and #202 suggested-name alignment. #205 is approved for implementation; #203 is design/audit; #201/#198 are design/sizing. #207 implementation is deferred and will not block v0.3.4. See [release completion handover](docs/handover/v0.3.4-release-completion.md). Proceed to exploratory acceptance, docs and final regression before requesting publication approval. Page B requires an action; explicit text assertions remain optional.

**TestLattice — codeless, application-aware test automation**

**Current release · [v0.3.5, 9 December 2026](https://github.com/leonard01/testlattice/releases/tag/v0.3.5).** Experimental continuous multi-page Discovery supports up to six reviewed same-origin page visits in a single browser session.

[Run TestLattice now](README.md#quick-start--run-your-first-test) · [Supported features](README.md#current-functionality) · [Upcoming releases](#release-roadmap) · [Next sprint](#v034-sprint-scope-checkpoint--7-december-2026) · [Longer-term direction](#longer-term-workstreams-not-committed-to-release-numbers)

### Where we are going

- **Today:** discover controls, author single-page or experimental multi-page flows, verify, approve, execute and investigate results without AI.
- **Next:** named suites and consistent test membership across the test lifecycle.
- **Then:** safe test editing, reusable flow composition with a basic visual builder, deterministic recording, better debugging and richer assertions.

Each release should deliver a small, independently demonstrable workflow. The core remains deterministic; AI is optional. The roadmap is directional, not a delivery-date commitment.

## v0.3.4 sprint scope checkpoint — 7 December 2026

**Authoring checkpoint.** [#209](https://github.com/leonard01/testlattice-development/issues/209) implements **Switch page** in the existing Flows editor. Page B requires a supported action and allows optional text checks. [Implementation handover](docs/handover/v0.3.4-switch-page.md)

**Core preview.** The v0.3.6 development branch runs reviewed clicks across same-origin visits within the 50-step budget, including returns to earlier URLs. Each visit keeps its own steps and optional text checks. Visits to the same URL share its saved controls. The whole flow shares one browser session, one approved test and one report.

```text
Page A: discover + act
  → reviewed transition to Page B
  → discover Page B controls + act + assert
  → repeat a reviewed transition when the journey continues
  → one approved test → one browser session → one Results/History record
```

[Codex handover](docs/handover/v0.3.4-navigation.md) · [Design and wireframes](docs/design/v0.3.4-navigation.md) · [Manual acceptance](docs/manual-testing/v0.3.4-two-page-preview.md) · [Sprint #206](https://github.com/leonard01/testlattice-development/issues/206)

| Issue | Sprint scope |
| --- | --- |
| #206 / #170 D / #210 | Continuous multi-page authoring and execution implemented on the private feature branch. Acceptance is in progress. |
| #197 | Explicitly review position and match count for repeated native buttons in ordinary flows. |
| #202 | Align Use suggested name buttons at the right edge of their cell. |
| #203 / #205 | UI audit and design rules, with collapsible Flow steps implemented. |
| #201 / #198 | Design/sizing for input-value Find text and dynamic Discovery from Elements |
| #207 | Optional Browser & Debug UI foundation, separate from Execution & Results, one-click maximise/restore, real available step evidence only |
| #171 / #195 / #211 | Deterministic regression and separately evidenced live-site coverage |

No general component composer, arbitrary navigation, live browser-streaming guarantee, sign-in, AI/memory reactivation or release permission in this checkpoint. Resolve technical sizing and material design choices before implementation. Existing single-page approved tests and history must remain unchanged.

**Product identity:** TestLattice — application-aware test automation. Branding/site work remains tracked in #166; the core platform is deterministic. Updated 7 December 2026.

## Vision

A unified environment for designing, reviewing, executing and maintaining tests across application layers, with AI assistance and human-controlled expectations. The platform should remain useful without an AI connection: approved tests, manual editing, deterministic execution, reporting and CI/CD must not depend on model availability.

The current focus is browser-based UI testing. We intend to establish reusable UI components, dynamic deterministic execution and then optional application intelligence before expanding into REST API testing. UI testing will continue to evolve; individual testing disciplines do not need to reach v1.0 before we develop another.

## Release roadmap

Follow the [release strategy](docs/release-strategy.md): preview → feedback → accepted capability milestone. Ship the smallest useful experimental workflow first; graduate it after its acceptance criteria are met. Do not delay a ready release for unrelated preview work. Full release validation and explicit publication approval remain required.

| Release | User-visible capability | Status |
| --- | --- | --- |
| v0.3.0–v0.3.2 | Deterministic Discovery/flows, review/execution/reporting, clearer element labels and scoped text assertions | Released |
| **v0.3.3** | Dynamic same-page Rescan, visible state badges, configurable observation and execution waits, clearer verification | **Published 7 Dec 2026** |
| **v0.3.4** | Continuous multi-page preview with reviewed same-origin navigation and optional destination actions and text checks | **Release approved 8 Dec 2026** · #206, #209 and #210 |
| v0.3.5 | Test Management: named suites, membership and consistent cross-screen grouping | Published 9 Dec 2026 · #134 |
| **v0.3.6** | Discovery groups, dropdown options, identity, navigation, text recovery, shared-element POC and dedicated live QA | Release removed pending URL Groups follow-up |
| Subsequent increment, number after sizing | Safe individual test editing/version history | #181/#80 |
| Later v0.3.x, if useful after sizing | Optional narrow whole-flow composition preview; iterate before graduation | Planned #164 |
| **v0.4.0** | Accepted visual builder combining reusable whole flows, shared-session multi-page execution and component/step results | Capability milestone #164 |
| Early v0.4.x | Deterministic manual interaction recording into reusable reviewed flows, with assertions/replay | Planned #63; exact version after sizing |
| v0.4.x | Iterative builder/UI improvements, browser/debug viewing, step screenshots/replay, component extraction/management, static parameters | Independently scoped; #207/#165/#164; exact numbers after sizing |
| v0.5.0 | Reassess milestone scope after v0.4.x; no duplicate first-builder milestone | Unassigned capability scope |
| v0.6 | Runtime data, dynamic assertions and conditional flows/branch coverage | Provisional |
| v0.7 | Optional application intelligence/AI and memory reactivation gates | Provisional |
| v0.8 | REST API testing, including boundary/negative cases | Provisional |
| Beyond v0.8 | Mixed-protocol execution, broader integrations/testing disciplines | Exploratory |

**Released vs planned:** the [README](README.md) covers supported v0.3.4 functionality. This roadmap describes future scope. The fixed earlier v0.4.1–v0.4.4 assignments and first graphical construction at v0.5.0 are superseded as commitments by the accepted 6 December direction.

### Accepted roadmap refinements — 5 December 2026

The maintainer accepted the external-review assessment and these planning changes after v0.3.1 publication. Keep the core sequence v0.3.2 text/refinement → v0.3.3 dynamic Discovery → v0.3.4 reviewed navigation → v0.3.5 suite-first Test Management → v0.4.0 shared-session composition. The new work is delivered as small, separately scoped increments; assign sub-release numbers when the individual scope is sized. It does not enlarge #178 or make every future capability a prerequisite for the next numbered release.

**Historical v0.3.1 decision:** [v0.3.1](https://github.com/leonard01/testlattice/releases/tag/v0.3.1) is published. The maintainer explicitly accepted #80 as a known non-blocking limitation for that release; preserve the documented **Save as new test** alternative. Version/history preservation remains part of the separately scoped #181 revision feature.

| Scheduling priority | Bounded increment | Required outcome |
| --- | --- | --- |
| Early follow-up after focused #178; coordinate with navigation | Complete reviewed page URLs | Support query strings and fragments in saved Discovery page/flow identity. Preserve the complete reviewed address and distinguish record/state values unless a later explicit typed parameter contract permits variation. Define canonicalization, storage, redaction, actual-destination matching and compatibility with existing saved pages. Literal URL support comes before URL parameterisation. |
| Early follow-up after #178; coordinate with dynamic controls | Richer flow assertions and readiness | Extend the saved-flow contract with input-value, checked/selected-state, enabled/disabled and visibility checks, then appropriate count and URL checks. Retain existing heading and area text scopes. Add bounded condition waiting and consistent timeouts while retaining target identity checks; never substitute fixed sleeps or an unreviewed target. Extend authoring, schema, approval, execution and expected/observed reporting together. This is distinct from #178's text/refinement UX. |
| Early, independently useful on existing single-page flows | Consistent first-failure evidence | Bring saved-flow failures to a consistent minimum: failed step, expected/observed values where applicable, failure category and a screenshot when safe and available. Explain missing evidence. Preserve artifacts with the executed snapshot/history. This can ship before multi-page composition and is distinct from the later per-step screenshot playback work (#165). |
| With the subsequent #181 safe editing increment; recovery UX may be split | Guided reviewed recovery and immutable versions | Build on the existing **Review as new target** route. Show approved/current target evidence, apply a chosen replacement to a working revision, reverify and approve a new snapshot. Preserve previous snapshots and runs; failed/cancelled revision leaves the approved version intact. Coordinate #181/#80 without reopening the v0.3.1 release decision. |
| Early independent automation increment; parameters and sign-in are not prerequisites | Approved saved-flow catalog CLI | Select approved saved-flow snapshots and run through the same validation, identity and page-contract path as the UI. Preserve the existing generic JSON CLI. Return deterministic exit status and usable JSON/JUnit results with failure evidence; never flatten signed flows into unrestricted generic definitions to bypass their contract. |
| Around stable v0.4.0 composition; separately scoped | Reviewed deterministic sign-in | Add a small supported same-origin sign-in journey using configured account/secret references, reviewed fields, verified signed-in outcome and defined failure/expiry behaviour. Reuse vault/session foundations where appropriate; keep secrets out of tests and reports. Specify artifact redaction/suppression. This future feature does not reactivate memory or AI, and existing authentication remains paused until its bounded implementation is authorised. |
| Later focused identity/maintenance improvement | Reviewed semantic locator strategies | Allow an explicitly reviewed unique role/name, label or test-ID strategy where appropriate, with scoped identity evidence. Tolerate harmless wrapper changes only when the approved target contract still holds. Ambiguity stops execution; no fuzzy automatic repair or target substitution. A fingerprint verifies selected evidence, not complete business meaning. |

Prioritise complete URL support, assertion/readiness work and consistent failure evidence as the first supporting scopes; a small catalog CLI can follow independently. A completed core milestone need not wait for all of them. Define the authentication increment alongside composition planning so a useful authenticated journey has an explicit place, while the first composition milestone remains independently deliverable.

**Shared acceptance rules**

- Dynamic Discovery observes the state after a reviewed prefix, including existing controls that became visible, enabled or editable. A bounded page rescan and conservative comparison are valid; observations do not prove that the last action caused every change. Save candidates explicitly and never silently rebind approved targets.
- Tests pin approved flow/component revisions. A new component revision leaves existing tests pinned to the old revision; adopting the new revision requires review. Keep the historical definition and evidence unchanged.
- Share a browser context across flows within one approved composed test; retain isolation between independent tests. Check actual destinations and application outcomes and report later steps as not executed after failure.
- Use representative resettable journeys to measure authoring effort, repeatability, controlled-defect detection, reviewed maintenance effort and intelligible evidence. Extend #171 with independent fixture effects and appropriate negative cases for each increment.
- Keep recorder and future AI proposals in the existing reviewable test model with explicit user assertions. Optional intelligence remains later; retain v0.8 API testing, including boundary/negative testing from minimal explicit user input. Open shadow roots and iframe origin boundaries are separate later support scopes.

**Manual observable authoring:** browser-interaction recorder #63 remains early v0.4.x after the accepted v0.4.0 composition contracts are stable. Start with same-page capture, stop, review, explicit assertions and replay, then supported two-page recording. Screenshot playback (#165) is independently scoped; component extraction, parameters, AI and authentication are not prerequisites. [Recorder scope and start criteria](docs/design/manual-test-recording-poc.md#start-criteria).

### v0.3 — Reliable UI test lifecycle
- Optimise model context and completion budgets; expose measured token consumption and rate-limit diagnostics.
- Preserve explicit requirements and negative constraints; review mappings and unresolved functionality.
- Separate actionability assertions from actions (clickable without clicking, enabled, disabled, editable and not visible); protect against unintended actions.
- Improve locator and text-assertion repair, navigation, test organisation and execution results.
- Complete applicable deterministic and live-model acceptance before release. General AND/NOT and independent multi-term checks remain tracked in the backlog; exact release scope is subject to acceptance and prioritisation.

**Feature freeze (4 December 2026).** Remaining v0.3 work covers the approved visual refresh, release-blocking fixes and acceptance. The release includes the deterministic Discovery lifecycle, saved elements and flows, ordinary tests, reporting and run trends. Advanced memory ships disabled under [#163](https://github.com/leonard01/ai-ui-testing-agent/issues/163). Authentication remains paused. DISC-R02 remains a release gate.

**Approved v0.3 visual refresh:** [#168](https://github.com/leonard01/ai-ui-testing-agent/issues/168) — TestLattice branding and bounded dark/light presentation refresh, responsive layout, existing navigation and reporting styling. [Design and acceptance](docs/design/testlattice-ui-refresh.md). Deliver incrementally before final candidate regression; retain broader #106 workspace work for later. No expansion of execution or memory scope.

**Release notes:** [v0.3.0 scope, verification and known limitations](CHANGELOG.md#030--testlattice-discovery-and-reporting).

**Deterministic lifecycle regression — [#171](https://github.com/leonard01/testlattice/issues/171) (5 December 2026):** audit and expand UI-driven Discovery → saved elements → flow → verification → approved test → Results/History coverage across all bundled site families. Target every implemented element/action pair and assertion variant with independent fixture effects, positive and negative paths, short and longer meaningful flows, and explicit accounting for unsupported/paused cases. Start with current v0.3 coverage and gaps, then grow with each release. No product scope expansion or live AI. [Design and acceptance](docs/design/deterministic-lifecycle-regression.md).

**Post-v0.3.0 priority gate — [#173](https://github.com/leonard01/testlattice/issues/173):** complete the maintainer-approved separation of public release materials and the private development workspace immediately after v0.3.0 publication, before v0.3.1 development. Preserve history and confirm development tooling/CI and public release access. Detailed migration instructions are held separately by the maintainer. This does not delay v0.3.0 or authorise repository administration now.

#### Historical v0.3.0 acceptance sequence

| Order | Milestone | Exit criteria |
| --- | --- | --- |
| 1 | Verify the memory freeze [#163](https://github.com/leonard01/ai-ui-testing-agent/issues/163) | Passed [full deterministic CI](https://github.com/leonard01/ai-ui-testing-agent/actions/runs/47343214592) and accepted by the maintainer on 4 December 2026. Independent review remains pending. [Manual isolation checklist](docs/manual-testing/release-memory-isolation.md). |
| 2 | Resolve [DISC-R02 saved-control identity](docs/engineering-reviews.md#disc-r02--a-saved-position-can-run-the-wrong-control) | Passed [full deterministic CI](https://github.com/leonard01/ai-ui-testing-agent/actions/runs/47351864899) for the original, replacement and legacy targets. The maintainer confirmed the recovery works. Complete independent review and record any remaining checks from the [manual target identity checklist](docs/manual-testing/discovery-target-identity.md). |
| 3 | Finish Discovery and Reporting acceptance | The maintainer accepted saved-element rediscovery. The Find text scope visibility follow-up is implemented and needs a [manual visual check](docs/manual-testing/discovery-results-area.md#e-check-scope-visibility-after-the-typography-update). Confirm the downloadable report and trends acceptance recorded in the [handover](DEVELOPMENT_HANDOVER.md). Review outstanding findings. |
| 4 | Deliver the TestLattice visual refresh [#168](https://github.com/leonard01/ai-ui-testing-agent/issues/168) | Capture the baseline, then refresh the theme, branding, workspace, existing screens and reports. Verify responsive and accessible presentation and preserve workflow behaviour. [Visual acceptance checklist](docs/manual-testing/testlattice-ui-refresh.md). |
| 5 | Validate the release candidate | Run full deterministic regression on the candidate and reconcile applicable safety and quality gates. Obtain explicit maintainer approval before merging, tagging or publishing. |

### v0.3.x — Incremental Discovery and composition preview; v0.4.0 — Accepted composition

**Test Management revised plan (7 December 2026):** v0.3.5 [#134](https://github.com/leonard01/testlattice-development/issues/134) delivers named suites first, shared cross-screen membership, per-test execution URLs and non-destructive membership operations. [Design](docs/design/test-management.md). #181/#80 safe individual editing/versions follow separately; #133 hierarchy and multiple memberships stay later. Preserve v0.4.0 graphical composition.

**Historical planning checkpoint (5 December 2026; superseded by the next-sprint checkpoint above):** v0.3.1 is published; the [v0.3.1 handover](docs/handover/v0.3.1-flow-ui-corrections.md) retains its implementation and acceptance record. v0.3.2 remains [#178](https://github.com/leonard01/testlattice-development/issues/178) text assertion/refinement UX, followed by v0.3.3 #170 A/B dynamic Discovery, v0.3.4 #170 D reviewed navigation, v0.3.5 #134 suite-first Test Management and v0.4.0 #164 composition. Apply the [accepted roadmap refinements](#accepted-roadmap-refinements--5-december-2026) as bounded supporting increments. Preserve existing architecture, reviewed page scope, approved snapshots, target identity and the current memory/auth pause. Use targeted checks at implementation checkpoints and full deterministic regression before release or on explicit request.

**Approved incremental release strategy — 5 December 2026.** During the pre-1.0 POC, use small, independently releasable increments: `0.x.y` sub-releases may introduce focused backward-compatible functionality as well as fixes; `0.x.0` milestones mark major new capabilities or architectural changes. This is an explicit project convention, not strict Semantic Versioning. Every published release requires applicable full deterministic regression on its final candidate, manual acceptance, independent review, updated coverage ledger and release notes, verified version and explicit maintainer publication approval. Do not bundle unrelated features or hold a completed release for later milestones.

| Version | Scope | Task |
| --- | --- | --- |
| v0.3.0 | Discovery, single-page flows, reporting and TestLattice branding | Released |
| v0.3.1 | Human-readable found-element details, flow loading and workflow header corrections | [#169](https://github.com/leonard01/testlattice/issues/169); #179, #177 |
| v0.3.2 | Intuitive text assertions and progressive search refinement | #178 |
| v0.3.3 | Initial element states, configurable same-page Rescan after a step, and verification results presentation | [#170 A/B](https://github.com/leonard01/testlattice-development/issues/170), [#194](https://github.com/leonard01/testlattice-development/issues/194), [#200](https://github.com/leonard01/testlattice-development/issues/200) |
| v0.3.4 | Proposed bounded continuous two-page test preview; terminal navigation as infrastructure | [#206](https://github.com/leonard01/testlattice-development/issues/206), #170 D |
| v0.3.5 | Suite-first Test Management: named suites and shared membership | [#134](https://github.com/leonard01/testlattice-development/issues/134) |
| Later increment | Safe editing and immutable versions/history | #181/#80 |
| Later v0.3.x — number after sizing | Optional composition POC, feedback and refinement | #164 |
| v0.4.0 | Accepted visual builder for whole-flow composition, one browser session, multi-page execution and flow-level reporting | [#164](https://github.com/leonard01/testlattice/issues/164) |
| Early v0.4.x | Deterministic manual test recording POC | #63, exact number after sizing |
| v0.4.x | Browser & Debug, local screenshot capture/playback, component management and typed static parameters | #207/#165/#164, independently scoped |
| v0.5.0 | Reassess milestone after v0.4.x | Unassigned |
| v0.6 | Runtime variables, dynamic assertions and conditions | Provisional |
| v0.7 | Application intelligence and optional AI | Provisional |
| v0.8 | REST API testing | Provisional |

The proposed v0.3.4 preview verifies one explicitly reviewed navigation action, scans the actual destination when requested, and continues with a Page B action and assertion in the same approved test/session. Page-local catalog identities remain separate. General reusable multi-flow composition and its graphical builder belong to v0.4.0. Keep query/fragment handling, richer state comparison, highlighting and changed-element UX separately scoped; do not force them into a release. No automatic navigation between composed flows, unreviewed cross-origin transitions, credentials, memory reactivation, or AI. #163, #159, DISC-R02 and #171 continue to apply.

[Detailed delivery plan](docs/design/v0.4-component-release.md). The prior combined v0.4 plan is superseded for scheduling; underlying scope and safety requirements are retained. No changes to the frozen v0.3.0 release. Later release numbers are directional.

**Manual observable test building — early v0.4.x (#63):** planned **New Test → Record manual test** authoring records supported browser interactions into reviewed reusable page-local flows. Add explicit assertions, approve a normal snapshot and replay through Results/History. Begin after stable v0.4.0 composition; screenshot playback is independent. Start with same-page recording, then supported two-page journeys. No AI, credentials, automatic assertions/learning or second runner. [Design and start criteria](docs/design/manual-test-recording-poc.md). Exact sub-release after sizing.

### v0.4.x–v0.5.0 — Recording, viewer and component evolution

- Early v0.4.x: #63 deterministic manual capture, review and replay POC; [design](docs/design/manual-test-recording-poc.md).
- Independently scoped #207: Browser & Debug viewer, maximisable evidence inspection; actual live view only after feasibility POC.
- Independently scoped #165 A/B: local per-step screenshot capture and historical visual replay, with evidence identity/privacy/retention safeguards.
- #164: richer graphical authoring, component extraction/library, version lifecycle and typed static parameters. Preserve pinned approved snapshots and past results.
- Assign sub-release numbers after sizing; v0.5.0 milestone is to be reassessed. Branching remains a later v0.6 direction.

### v0.6 — Dynamic deterministic automation (provisional)
- Remaining #164 runtime capture, typed outputs, arithmetic and dynamic assertions, bounded observation, IF/ELSE, AND/OR/NOT and additional Boolean operators as useful.
- Extend the same visual editor to branches/joins; explicit state contracts, selected-path evidence and branch coverage.
- Synthetic price-feed and auction acceptance with independent expectations, controlled concurrency/fault fixtures and no real transactions. Conditions must not hide assertion failures; no arbitrary code or unbounded loops.

### v0.7 — Application intelligence and optional AI (provisional)
- Resume #104/#129/#130 only after explicit approval and #159 mutation acceptance; build on verified components rather than inventing individual interactions. #165 C optional AI execution audit and provider work/benchmarks remain separate staged scope.
- Preserve memory code, evidence, tests and earlier targets; no automatic reactivation. The following historical plan is retained as design context and does not override the Discovery-first decision.

The next memory release retains [#159](https://github.com/leonard01/ai-ui-testing-agent/issues/159) as a reactivation gate. Backlog design work includes [page labels for scanned controls](docs/design/discovery.md#backlog--identify-scanned-controls-before-saving), [suite naming and the Run Tests redesign](docs/website-test-suites.md#backlog--refactor-run-tests-and-add-suite-management), and further reporting expansion.

**Engineering pivot:** discovery and verified application knowledge are the foundation of test generation, rather than by-products of executing an AI-generated script. The existing runner, reviewer, validation and test infrastructure remain the foundation of the product.

**Current checkpoint (30 November 2026).** Increment 2a adds page-local bulk selection, persisted scan history, name edits and confirmed removal. Increment 3 adds local single-page flow authoring with ordered steps that reference saved elements. Both are implemented on the feature branch for independent review and manual acceptance. [Discovery design and acceptance](docs/design/discovery.md#increment-3-manual-acceptance).

**Latest Discovery checkpoint.** A standalone **Find text** step can inspect or verify exact visible text across the page, inside one selected results area, or in a native HTML heading. Additional targets and triggers require separate approval. Authentication and credential-backed authoring are paused. [Discovery interaction checklist](docs/design/discovery-interaction-checklist.md).

**Increment 4 is implemented on the feature branch.** Saved single-page flows can be run in Discovery with lightweight results shown below the editor. Independent review and manual acceptance are pending. [Increment 4 checklist](docs/design/discovery.md#increment-4-manual-acceptance).

**Earlier prototypes (paused):** Authentication and advanced discovery are inactive in the default workspace. Their code, stored data and regression coverage are preserved. Ordinary test generation and execution continue.

Historical memory design sequence (not active v0.4 work):

1. **Discovery architecture and contracts.** Define independent discovery boundaries, an evidence/provenance model, application/environment scope, stable identities and page/state representations. Establish migration or coexistence with the existing prerequisite and control-memory prototypes.
2. **Read-only discovery.** Build a dedicated discovery entry point independent of test generation; catalogue supported HTML elements, semantics, interactions, hierarchy, containers, links and known navigation. Bound depth, page count, time and scope. Represent incomplete, blocked and ambiguous discovery explicitly; never claim comprehensive coverage from a partial crawl.
3. **Persistent application knowledge.** Store verified observations and relationships, distinguish static page structure from dynamic state, and track source, freshness, conflicts and confidence. Support review, edit, disable and deletion; consider import/export after the core model stabilises. Do not retain credentials, raw form values or unnecessary sensitive DOM data.
4. **State transitions and learning.** Record observed state changes from approved interactions; distinguish observations from inferred transitions and verified requirements. Explore state-changing workflows only with explicit authorization and suitable test data. Learn from successful approved runs and human-approved repairs without automatically treating observed behavior as correct.
5. **Knowledge-informed generation.** Retrieve relevant context by application, state and test intent; preserve requirements, uncertainty, human review and deterministic validation. Offer meaningful, low-friction recovery for unknown or ambiguous targets. Avoid replaying or guessing actions solely to fill gaps in the model.
6. **Measure effectiveness.** Run controlled comparisons on fixed scenarios with memory off, empty and populated. Track requirement, action, locator and assertion fidelity separately from schema validity, execution outcomes, reviewer effort and token cost. Establish a reproducible baseline before claiming improvement.

The existing development branch's deterministic checkpoint is commit `78a7ea8` ([full CI](https://github.com/leonard01/ai-ui-testing-agent/actions/runs/46265081163)). The narrow control-memory implementation and its passing lifecycle tests are a starting point, not the final application knowledge architecture.

The authentication feature branch implements named-account discovery, isolated sign-in and logout verification, and separate retention of scoped evidence. Verified sign-in prerequisites can be offered during generation when the account is explicitly requested. See the [authentication acceptance checklist](docs/authentication-discovery.md). Credential overrides for ordinary test generation and execution, external SSO, and MFA remain later work.

A persistent requirements repository with stable IDs, test links, coverage gaps and change impact remains planned. Prioritize discovery and memory contracts before this work, broader provider integration and speculative prompt tuning. Preserve the longer-term unified platform vision.

Acceptance for the current Discovery release requires the deterministic Discovery and reporting lifecycle, verified memory isolation (#163), correction of DISC-R02 and all applicable existing safety/quality gates. The following memory release requires conservative state/transition learning, generation consuming relevant evidence without overriding tester intent and measured comparisons against the existing baseline.

**Historical memory-release quality targets (29 November 2026; retained for v0.7 planning).** The maintainer prioritizes a measurable generation-success target rather than requiring perfect nondeterministic output. Adopt a target of at least 95% first-model-pass generation fidelity on supported scenarios, after deterministic validation/correction but without model retry or manual edits; at least 98% final fidelity after bounded automatic recovery; and at least 99% final structured-schema acceptance. Report clean unrepaired first-pass fidelity separately. These are engineering targets, not measured results or a claim about arbitrary sites. Use a frozen representative acceptance suite of at least 100 distinct scenarios, including held-out workflows, multi-state interactions, negative requirements and ambiguous targets; repeat cases to measure variability and report coverage and uncertainty. The final release gate remains subject to maintainer acceptance.

**Next memory-release blocker, conditional deferral — application mutation testing ([#159](https://github.com/leonard01/ai-ui-testing-agent/issues/159)).** #159 is not resolved. It may move out of this release only after #163 proves learning/retrieval/recovery are disabled in the shipped default workspace. Acquire and explicitly approve valid site memory, freeze it, then change data, control identity/availability and navigation or workflow structure at the same origin and URL. Compare memory off, empty and populated using independent expectations and real execution. Verify valid knowledge remains useful, current evidence takes priority, false positives and unintended actions are prevented, and invalid evidence can be quarantined and replaced only with explicit approval. All deterministic mutation cases and relevant controlled live comparisons must be evaluated before memory is released or reactivated; later-state uncertainty must be reported rather than assumed away.

**Current-release Discovery usability task.** Clarify the scope of **Find text** in the flow editor and verification results. The maintainer confirmed the existing scoped check works and requested clearer presentation before release. [Find text scope task](docs/design/discovery.md#current-release-task--clarify-find-text-scope).

Require all deterministic regressions and critical safety/requirement-preservation checks to pass, and actionable recovery guidance for all supported failure categories exercised by the acceptance suite. Distinguish generation fidelity from runtime execution and human review. Do not count incomplete runs, quota errors or unavailable sites as passes; report them separately and require completion of the planned acceptance evaluation before declaring the target met. Do not retune on the held-out acceptance set. Preserve independent expectations and report results by workflow/site family as well as aggregate rates. No release readiness claim from a six-case exploratory memory benchmark.


### Cross-release backlog — professional workspace and platform foundations
- Build on v0.3 #168 design system and themes; refine consistency and accessibility incrementally.
- Refine test explorer, editor, test organisation, evidence and failure investigation. Consider visual element inspection and scoped DOM assertions based on backlog priority.
- Review a page selector within website suites in Run Tests and move suite deletion into dedicated Suite Management. [Run Tests backlog](docs/website-test-suites.md#backlog--refactor-run-tests-and-add-suite-management).
- Review daily run trends and their History drilldown, then scope version-aware comparisons separately. Continue improving requirement coverage, AI usage and reproducibility. [Reporting design](docs/design/reporting.md).
- Deliver the approved saved-flow catalog CLI as a bounded supporting increment, using the same snapshot validation and executor as the UI; keep the existing generic JSON CLI. Parameters, authentication and multi-page support are not technical prerequisites. Continue portable results and framework interoperability.
- Prepare a modular architecture with shared lifecycle, reporting, memory and AI services; extract boundaries through real reuse rather than speculative rewriting.
- Revisit repository and product naming. UI milestone, not completion of all UI features.


### v0.8 — REST API testing prototype (provisional)
- Deterministic HTTP runner, request/response editor, methods, headers, authentication through secure references, environment variables and assertions.
- OpenAPI import/discovery, natural-language generation and explicit review of expected responses.
- Shared requirements, memory, reporting, test organisation and CI/CD.
- Begin with manually authored and executable API tests without AI, then add AI assistance.
- Include a boundary/negative-testing component: derive reviewable cases from explicit ranges, types and constraints with minimal user input. Keep expected outcomes human-controlled; share versioning, review, reporting and catalog infrastructure with UI testing through a separate HTTP execution adapter.
- Establish foundations for mixed UI/API workflows, shared variables, data setup/cleanup and later protocol adapters.


## Longer-term workstreams (not committed to release numbers)

| Workstream | Intended direction |
| --- | --- |
| Cross-layer testing | Combine UI, REST, gRPC, GraphQL, database and messaging actions in one workflow, passing typed values and evidence between steps. |
| Functional/integration testing | Registered execution adapters, existing harnesses and service/domain context rather than arbitrary AI-generated code execution. |
| Change-driven test intelligence | Configurable PR-triggered analysis, from risk overview to test recommendations, impacted regression selection, reviewable scripts and permitted execution in isolated environments. Manual/push triggers opt-in; incremental diff analysis, evidence-backed repository memory and feedback. |
| Quality analytics | Flakiness, failure clustering, traceability, change impact and test effectiveness; measure accepted suggestions, correction rates and costs. |
| Framework interoperability | Import/orchestrate/export existing suites and collect common results; avoid requiring migration to a proprietary runner. |
| Additional disciplines | Contract, accessibility, performance, security-oriented checks and controlled chaos testing, subject to appropriate adapters, safety boundaries and validation. Unit testing is not a target discipline. |

## Architectural principles

- Discover and understand the application before generating tests; retrieve verified, relevant evidence rather than relying on model speculation.
- AI for interpretation and recommendations; deterministic code for execution, validation and reporting wherever practical.
- Human-controlled expectations; explicit authorization for state-changing or destructive actions.
- Provider independence and measurable AI cost/quality.
- Persistent, reviewable, evidence-backed knowledge; scoped credentials and least-privilege access.
- Modular monorepo as the initial direction, with optional/selective builds and tests as modules mature.
- Existing frameworks and CI/CD should remain interoperable. No need to reach v1.0 in any module before moving to another.

## Tracking and contributions

This roadmap describes direction, not a promise that a feature already exists. Priorities can change with testing feedback. See [GitHub Issues](https://github.com/leonard01/ai-ui-testing-agent/issues) for detailed backlog and [GitHub Releases](https://github.com/leonard01/ai-ui-testing-agent/releases) for published functionality. Feedback and reproducible use cases are welcome.
