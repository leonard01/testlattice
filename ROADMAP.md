# TestLattice roadmap

This is a personal QA engineering project, so the roadmap is a working set of ideas rather than a product commitment. Some experiments may work well, some may change direction, and some may never ship. I prefer to build small proofs of concept and learn from actual use before committing to larger features.

The main direction is deterministic testing: reviewed actions, explicit expected outcomes and reproducible evidence. AI-assisted authoring is optional; the core should work without it.

## Current foundation — v0.3.10

Multi-domain suites, reusable flows, reviewed shared controls and page transitions, improved advisory previews, and a more useful regression process. See the [changelog](CHANGELOG.md) for what has actually been released and its limitations.

## Next — v0.4.0 graphical builder

The development preview supports graphical drafts with page-specific controls, explicit verification settings, maximum waits and pinned flows. Authors can connect cards, group visits, save unfinished work, recover edits and review dependency updates. The builder includes severity filters, issue navigation, step suggestions, search, multi-selection, a minimap and full-screen editing. [Switch editors](docs/manual-testing/editor-switch.md) for supported steps. Signed revisions support graphical execution, reviewed click destinations and mixed suites. [Conditional testing](docs/manual-testing/conditional-testing.md) adds structured IF arms, grouped observations, shared continuations and per-revision coverage. Nested layouts and compatibility remain under review. [Try the review checklist](docs/manual-testing/visual-review.md)

[Verify](docs/manual-testing/verification.md) now uses the same runner for temporary working snapshots in both editors. Review prerequisites, follow actual conditions and compare the latest five attempts. Approved runs retain permanent history. Independent acceptance of the preview is still pending.

Website compatibility and capability-based test coverage are ongoing improvement objectives, not claims of current support or prerequisites for every small release.

### Candidate checks

[Begin test and text verification](docs/manual-testing/v0.4-retest.md) simplify graphical entry. History shows full recorded batches with current membership separately. Cancellation keeps observed outcomes. Verify identifies changed drafts where possible. The [GUI demo](docs/manual-testing/v0.4-gui-demo.md), independent retest and human review precede any release decision.

## v0.5.0 — separate API proof of concept

Carry the API requirements into their own implementation, demonstration and UAT cycle. Plan for OpenAPI/Swagger ingestion, configurable deterministic generation, explicit assertions and browser-independent execution. The first increment excludes AI. Later v0.5.x work will explore domain-aware profile recommendations and configurable generation, with financial transactions as the first candidate. AML, declarative community profiles and optional specialist agentic review remain future ideas.

## Following increments — authoring and verification

- Improve graphical editing and deterministic suggestions.
- Extend text comparisons (planned v0.4.1) and multi-condition, action-linked verification (planned v0.4.2), subject to sizing and dependencies.
- Explore recording manual browser interactions into reusable flows, with review before adoption. Recorder sequencing remains open.
- Improve timing, navigation, editing/version history, suite automation, coverage and reviewed deterministic sign-in. Sign-in is paused for now. Broader visual redesign is deferred.

## Experiments and longer-term ideas

- **Test effectiveness:** challenge tests with controlled, requirement-linked faults and distinguish detected failures from surviving faults or inconclusive runs. A passing suite alone does not demonstrate effective tests.
- **Defect investigation:** reproducible reports, diagnostics and regression suggestions based on actual evidence. Optional advisory AI investigation is a later possibility, not an execution authority.
- **Further deterministic tooling:** static analysis, change impact, coverage and test integrity; database/command integration where useful. These are ideas to evaluate, not scheduled commitments.

The order of these experiments is not fixed. I intend to strengthen the deterministic foundations before expanding non-deterministic assistance.

## Boundaries

TestLattice is an experimental local Chromium project, not a production-ready platform. Use trusted applications and synthetic data. No compatibility guarantee, autonomous correctness claim or promise of delivery dates. See [current functionality and limitations](README.md).
