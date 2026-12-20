# TestLattice roadmap

This is a personal QA engineering project, so the roadmap is a working set of ideas rather than a product commitment. Some experiments may work well, some may change direction, and some may never ship. I prefer to build small proofs of concept and learn from actual use before committing to larger features.

The main direction is deterministic testing: reviewed actions, explicit expected outcomes and reproducible evidence. AI-assisted authoring is optional; the core should work without it.

## Delivered in v0.4.0

The [graphical builder](docs/examples/06-graphical-stock.md) brings actions, reusable flows, reviewed transitions and structured branches together. It builds on v0.3.10 multi-domain suites and shared controls. Start with **+ New Test**, save or recover a draft and [switch editors](docs/manual-testing/editor-switch.md) for supported edits. [Verify](docs/manual-testing/verification.md) tests a working snapshot. Approved revisions run separately or alongside ordinary tests. Reports retain the recorded membership, cancellation outcome and observed branch coverage.

The quality objective remains at least 95% compatibility across eligible websites and at least 95% of eligible site functionality testable. Neither has been demonstrated. Both require a separate benchmark with independent checks of application outcomes.

## Release candidate · v0.5.0

The release branch contains an experimental [API workspace](docs/api-workspace.md) for deterministic testing. The API candidate awaits final maintainer review. The [public practice examples](examples/api-specifications/public/README.md) have narrow opt-in permissions. The authorised regression covers the API module and targeted UI compatibility. Full browser regression and publication require separate decisions.

- Read OpenAPI/Swagger definitions and support GET and POST operations.
- Configure happy paths, negative cases, boundaries and expected status checks. Offer adjustable variance and a mode covering every supported generation combination within a hard limit of 5,000 tests.
- Limit execution to authorised targets with controls for requests that can change data. Report coverage and preserve the evidence needed to reproduce failures.
- The controlled warehouse demonstrates 1,000 cases. A separate [recorded Authors exercise](docs/api-workspace.md#what-was-exercised) covers a public read and simulated POST. Broader compatibility remains unverified.

The [candidate notes](docs/releases/v0.5.0.md) describe scoped review reasons, explicit approval, local POST-to-GET dependencies and historical results. Recheck the candidate against the [offline scenarios](docs/manual-testing/api-final.md) when verifying a checkout. General-purpose execution against other authorised services remains future work.

## Subsequent API work

The two objectives are deterministic intelligence and community-driven testing practices. First priority is discovery and test generation without requiring Swagger. Proposed sources include HAR and Postman imports, opt-in browser network discovery and framework-aware source scanning. Reconcile sources into a reviewable catalogue and optionally reconstruct a provisional OpenAPI document. Preserve provenance and require human confirmation of business expectations.

Further proposals include percentage and standard deviation sampling, domain profiles, community-contributed testing methodologies and integrated browser, API and database journeys. These are ideas for later work. [Contribute a proposal or reproducible example](https://github.com/leonard01/testlattice/issues/new).

Explore domain classification with explainable recommendations. A financial transaction profile could propose amount boundaries, precision and duplicate checks. Users would configure business rules explicitly, including any AML or compliance thresholds. Endpoint names cannot establish those expectations.

Later work includes user-defined chained API journeys, community-authored declarative profiles, validation, import and export, versioned distribution and optional specialist agentic review. These remain proposals.

## Following increments — authoring and verification

- Improve graphical editing, deterministic suggestions, screenshot playback, richer components and static parameters.
- Explore recording an entire flow, inserting recorded steps and re-recording individual steps. Explore advanced application memory only after explicit review of safety and retention.
- Extend text comparisons (planned v0.4.1) and multi-condition, action-linked verification (planned v0.4.2), subject to sizing and dependencies.
- Require review before adopting recorded interactions. Recorder sequencing remains open.
- Improve timing, navigation, editing/version history, suite automation, coverage and reviewed deterministic sign-in. Sign-in is paused for now. Broader visual redesign is deferred.

## Experiments and longer-term ideas

- **Test effectiveness:** challenge tests with controlled, requirement-linked faults and distinguish detected failures from surviving faults or inconclusive runs. A passing suite alone does not demonstrate effective tests.
- **Defect investigation:** reproducible reports, diagnostics and regression suggestions based on actual evidence. Optional advisory AI investigation is a later possibility, not an execution authority.
- **Further deterministic tooling:** static analysis, change impact, coverage and test integrity; database/command integration where useful. These are ideas to evaluate, not scheduled commitments.

The order of these experiments is not fixed. I intend to strengthen the deterministic foundations before expanding non-deterministic assistance.

## Boundaries

TestLattice is an experimental local Chromium project, not a production-ready platform. Use trusted applications and synthetic data. No compatibility guarantee, autonomous correctness claim or promise of delivery dates. See [current functionality and limitations](README.md).
