# TestLattice roadmap

Updated 6 December 2026.

TestLattice is developing a complete browser-testing workflow: discover controls, reuse flows, review expectations, run tests, investigate results and maintain tests as applications change. Priorities are dependable execution, understandable evidence and accessible authoring. Approved tests should remain useful without AI.

This roadmap describes direction, not delivery dates. Small releases introduce focused improvements; substantial workflows start with an optional experimental proof of concept and graduate after feedback and validation.

## Current published release

**v0.3.2 is released.** It builds on deterministic Discovery, saved elements and single-page flows, reviewed test execution, reporting and History. It improves text assertions, search-scope refinement and the assertion editor.

**v0.3.3 is under validation, not yet published.** See the [README](README.md) for the available workflow and the [changelog](CHANGELOG.md) for shipped functionality.

## Upcoming release sequence

| Release | Status | Intended outcome |
| --- | --- | --- |
| **v0.3.3 — Dynamic Discovery and verification** | Under validation | Understand observed visible/hidden, enabled/disabled and read-only states. Explicitly replay a flow prefix, rescan the same live page, review and save newly available controls, and continue authoring. Verification shows the actual verdict, first failure, evidence and steps not executed. |
| **v0.3.4 — Reviewed page transitions** | Planned | End a page-specific flow with an explicitly reviewed same-origin navigation, verify the destination, and discover its controls without losing the reached application state. Save a separate flow for that destination page. |
| **v0.3.5 — Small Test Management increment** | Planned | Make existing tests easier to edit and resume through the existing editor. Review and approve a working revision while preserving the previous approved test and historical run evidence. Keep current website grouping. |
| **Later v0.3.x — Composition preview** | Optional POC; number unassigned | Prove a complete build → review → save → execute journey using reusable whole flows. Two compatible flows on one page are the proposed first slice; exact preview scope still needs sizing. |
| **v0.4.0 — Dependable composed tests and basic GUI** | Planned capability milestone | Select, order and inspect whole-flow components in a simple graphical builder, save an approved test, and execute supported multi-page journeys in one browser session with clear component and step results. |

**Navigation and composition:** v0.3.4 verifies a final transition and supports destination-page authoring. Chaining page flows into one approved end-to-end test belongs to composition. v0.4.0 requires dependable supported multi-page execution.

The v0.3.5 increment stays small. Named suites, hierarchy and broad management tools are separate follow-ons.

## Components, tests and suite context

The first components are **complete saved page flows**, assembled as ordered cards through the same approval, execution and results workflow as other tests. Extraction, nesting and a large graph canvas are not prerequisites.

Each approved test preserves the reviewed versions of its flows. Editing a source component does not silently change existing approved tests or previous results. Adopting a newer version requires review.

Components, tests and the editor share a visible selected-suite context. Lists, creation and saving belong to that suite. Current URL-based website grouping is the starting point; later named collections may span multiple URLs. Membership remains separate from component page/state compatibility. Cross-suite reuse needs its own explicit design.

## Authentication and signed-in journeys

**A small deterministic sign-in capability is planned around stable v0.4.0 composition, with no release number assigned.** It is not a prerequisite for the first composition milestone.

The intended first increment supports a reviewed same-origin sign-in journey using configured account and secret references. It must verify the signed-in outcome, define failure and session-expiry behavior, and keep credentials out of saved tests and reports. Evidence capture must respect those boundaries.

Existing authentication prototype work remains **paused in the default workspace**. Its reusable foundations can inform this bounded increment; the plan does not imply that authentication is currently available through ordinary Discovery. External SSO, MFA and broader account workflows remain later scope. Adding sign-in does not reactivate application memory or AI learning.

## v0.4.x — Improve authoring, execution and results

Exact sub-release numbers are **unassigned**. These are separate increments, rather than one large GUI release:

| Priority area | Intended outcome |
| --- | --- |
| **Graphical authoring and investigation** | Develop the basic builder while improving run → investigate → revise → verify → rerun. Present plain-language outcomes, reveal technical details when useful, and distinguish failure from incomplete execution. |
| **Early deterministic recording** | After accepted v0.4.0 composition, observe supported browser interactions, review page-local flow candidates, add explicit assertions and save reusable flows. Start with a bounded recording POC, independent of full screenshot playback or an expanded GUI. |
| **Screenshot evidence and playback** | Add per-step evidence and a useful execution timeline. Consistent first-failure evidence is an earlier, independently useful improvement and need not wait for full playback. |
| **Component extraction and management** | Later, extract useful portions of flows and improve component organization. Whole-flow reuse comes first. |
| **Static parameters** | Later, reuse reviewed flows with explicitly defined, typed input values. Runtime data and branching belong to a separate milestone. |

v0.5.0's capability scope remains to be agreed; graphical authoring starts with the basic v0.4.0 builder.

## Supporting capabilities and automation backlog

The following work has **no assigned release number**. Items will be scoped separately; the next release need not complete the whole backlog.

| Area | Planned improvement |
| --- | --- |
| **URLs, checks and readiness** | Support complete reviewed query/fragment URLs; expand value, checked/selected-state, visibility and availability assertions; add bounded condition waiting while retaining target identity checks. |
| **Failure evidence and maintenance** | Show expected/observed evidence and meaningful failure categories; support reviewed target recovery and new test revisions while retaining original results. |
| **Suite organization** | Add named collections and test membership, then consider hierarchy and richer organization separately. Improve repeat execution, failed-test reruns and version/environment-aware comparisons. |
| **Saved execution profiles** | Make suite run configuration explicit, reusable and reproducible. |
| **Workers and isolation** | Run independent tests through controlled workers while protecting shared accounts, data and other constrained resources. |
| **Command-line execution and CI/CD** | Extend existing CLI execution with approved saved-flow selection, then suite/profile execution, deterministic exit status and portable JSON/JUnit results using the same execution contracts as the UI. |
| **Scheduling** | Add scheduled suite execution with explicit runner-availability and overlapping-run policies, after the underlying execution workflow is dependable. |
| **Coverage and recommendations** | Review Discovery coverage and application changes, identify missing outcome checks, and export review context before adding optional agent-assisted recommendations. Users retain control of expectations. |

Profiles, isolated workers, CLI/CI and scheduling form a proposed dependency sequence, not committed release assignments. A small approved-flow CLI can also be useful independently of authentication, parameters or multi-page composition.

## Live-site validation and growing regression coverage

An ongoing QA workstream will test supported journeys on different independently implemented live websites, then retain proven site/function combinations as regression cases. Begin with suitable public automation demos and supported same-page workflows; expand to navigation, composition and authentication as those capabilities become available.

Each candidate must work through the actual TestLattice lifecycle: discover controls, save a flow, verify it, approve and execute a test, then inspect Results and History. Check the intended effects independently, repeat the reviewed journey in fresh sessions, and preserve its expectations and evidence before promoting it to regression. A successful journey demonstrates that specific scenario, rather than universal support for the whole site.

Coverage should vary forms, dynamic controls, repeated items, scoped assertions and journey complexity. Keep the proven set while exploring new sites. This track uses deterministic execution without AI and complements the controlled bundled regression suite.

External runs will report product defects, site changes, unavailable environments and unsupported cases distinctly. Blocked cases do not count as passes, and diagnostic reruns retain the original result. Confirmed product defects should also gain a controlled fixture regression where practical. The first deliverable is a small, explicitly run external regression pack; recurring campaigns can be configured separately after the pilot is stable. This is planned QA work, with no new live-site results claimed here.

## Longer-term direction

These milestone numbers remain provisional.

| Milestone | Direction |
| --- | --- |
| **v0.6 — Dynamic deterministic execution** | Capture runtime values, use typed outputs and dynamic assertions, and introduce conditional paths with explicit branch evidence and coverage. Extend the same editor and runner. |
| **v0.7 — Optional application intelligence** | Use reviewed application knowledge and reusable components to assist test generation and maintenance. Memory and learning remain paused until separately validated; recommendations must preserve user intent and current evidence. |
| **v0.8 — REST API testing** | Begin with manually authored deterministic HTTP tests, explicit response assertions and shared reporting. Add OpenAPI support, reviewable boundary/negative cases and optional AI assistance in further increments. |
| **Further exploration** | Mixed UI/API/database workflows, registered command adapters, framework interoperability, requirements traceability and quality analytics. Additional protocols and testing disciplines need their own scoped designs. |

Across these stages, successful interactions and verified business outcomes remain distinct. Testers choose the checks; execution records what happened and preserves the evidence needed to assess it.
