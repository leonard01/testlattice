# TestLattice roadmap

**Intelligent by design. Deterministic by default. Community-driven.**

TestLattice grows through small, modular proofs of concept. Each should solve a useful task from setup to evidence, keep its limits visible and earn wider use through repeatable examples and feedback. The candidates below have no fixed dates, release numbers or delivery order.

## Available today

The [graphical builder](docs/examples/06-graphical-stock.md) complements the standard browser editor. Reuse flows, connect pages, add conditional branches and inspect the path taken by an approved revision. [Verify](docs/manual-testing/verification.md) checks a working draft separately.

The [v0.5.0 API Testing POC](docs/releases/v0.5.0.md) brings deterministic contract-based generation, review, saved suites and controlled execution to the same workspace. Try the [warehouse walkthrough](docs/manual-testing/api-workspace.md) before exploring [public examples](examples/api-specifications/public/README.md).

## Near-term candidates

| Idea | First useful outcome |
| --- | --- |
| Deterministic Text Generator (#433) | Produce repeatable edge and boundary inputs for text fields. |
| Parameterised test execution (#302) | Exercise a reviewed journey with several datasets and report each result. |
| One-click negative UI test derivation (#440) | Derive an invalid-input case from an existing test for review. |
| Playwright Test Quality Scanner (#414) | Identify weak or missing checks in existing Playwright tests. |
| Integrated UI/API testing (#378) | Check browser and service behaviour in the same authorised journey. |
| Defect Assistant (#374) | Turn failure evidence into reproducible steps and a reviewable report. |
| PostgreSQL testing (#379) | Verify data outcomes in a controlled database fixture. |
| Regression Scanner (#375) | Suggest relevant tests from a change and explain why they were selected. |
| Model-independent AI Handover Generator (#421) | Prepare a reviewed, sanitised handover for an optional external assistant. |

## Longer-term direction

- **Community methods.** Explore modular generator profiles, versioned examples and shared test oracles. Keep domain assumptions explicit. A field name alone cannot define a business rule.
- **Browser testing.** Explore reusable field constraints, expanded site memory, recording, richer verification, deterministic test transformation and comprehensive negative UI testing. Advanced memory and dedicated Discovery sign-in remain paused.
- **API testing.** Explore more response assertions, constraint interpretation, request dependencies and sources such as HAR or Postman. Keep source provenance and human review. Evaluate feasible combinations and coverage gaps before adding volume.
- **Beyond the browser and API.** Explore database, messaging and distributed systems testing with controlled environments and observable effects.

With each future release, aim to add several independently maintained API examples. Check permission, provenance and provider limits first. Generation and execution remain separate decisions. Keep explicit target and operation grants, separate POST consent and bounded dispatch.

The browser research goals remain 95% compatibility across eligible websites and 95% of eligible site functionality testable. Neither has been demonstrated. Both need independent outcome checks.

[Propose a method or synthetic example](https://github.com/leonard01/testlattice/issues/new) · [Current capabilities and limits](README.md)
