# TestLattice examples

Practical, step-by-step guides for the deterministic testing workflow. Start with the [Quick Start](../../README.md#quick-start). All examples use public practice or bundled local sites and require no AI account or API key.

For API testing, start with the [v0.5.0 warehouse walkthrough](../manual-testing/api-workspace.md) or [watch both demonstrations](../releases/v0.5.0.md#watch-the-demonstrations).

The application remains a pre-1.0 proof of concept. The composition and text-verification guides cover the v0.3.9 candidate. The graphical example comes from v0.4.0. Earlier examples retain their v0.3.8 capture provenance. Each guide includes captures from the running application and describes the expected outcome and the candidate check. Public sites can change.

| Example | Demonstrates | Environment |
| --- | --- | --- |
| [01 — Single-page task list](01-single-page-task-list.md) | Discovery, flow authoring, exact assertions, approval, execution and History | Bundled |
| [02 — Test Suite pages](02-suite-pages.md) | Suite creation, suggested pages, page-specific scans and reviewed navigation | Bundled |
| [03 — Books to Scrape and reusable flows](03-reusable-flows.md) | Multi-page flows, composition, revision propagation, suite execution and transfer | Public live sandbox |
| [04 — Text verification and scope](04-text-verification.md) | Search/refinement, exact text and a deliberately wrong expectation | Bundled |
| [05 — Delayed controls and Rescan](05-delayed-controls.md) | Dynamic discovery, reviewed prefix replay and execution waits | Bundled |
| [06 — One approved test, two stock states](06-graphical-stock.md) | Graphical authoring, transient Verify, suite execution and branch evidence in v0.4.0 | Bundled |

## How to use the examples

- Start the local application and demo sites with `npm run start:demo`.
- Use a fresh practice workspace or unique suite, flow and test names. Reuse existing reviewed controls if available.
- A flow verification is not approval. Review the exact steps and expected outcomes before saving and executing an approved test.
- Never substitute arbitrary controls, weaken an assertion to make a test pass, or bypass restrictions. Use synthetic values only.
- If a live example is inaccessible or an identity cannot be confirmed, report the actual limitation and use the bundled examples instead.

The [live-site examples guide](../live-site-examples.md) lists additional historical QA scenarios; it is not a guarantee of current compatibility. The [main README](../../README.md) retains the end-to-end overview and local quick-start tutorial.

## Version and screenshots

The guides include captures from the v0.3.8 and v0.3.9 candidates. The [capture register](assets/README.md) tracks the views and their capture conditions. Review each guide against every release and retain screenshots that still match the application.
