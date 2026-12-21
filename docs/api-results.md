# API execution and reporting · experimental

Use [suite review](api-suites.md) to pin an eligible selection. The [controlled walkthrough](manual-testing/api-results.md) uses synthetic requests only. The [API workspace](api-workspace.md) presents these reports. They use the existing [execution safeguards](api-execution-policy.md). A stored approval grants no permission to send requests.

## Execution controls

```ts
import {startExecution} from "./api/execution.js";
import {openReport, approveFailureRerun} from "./api/report.js";

const task = startExecution(store, fixture, approval.id, permit, {stopOnFailure: false});
const snapshot = task.progress();
// A later user action can call task.cancel().
const run = await task.completion;
const report = await openReport(store, run.id);
const summary = report.summary();
const failures = report.results({verdict: "assertion-failed"}, 0, 50);
```

Use the actual bound target, total planned requests, explicit POST permission and explicit bulk permission. Choose the profile, concurrency, rolling rate and request timeout when authorizing the controlled server. A run can never raise those limits. Each request timeout also respects its own lower setting. The gate uses a rolling second, so a finite run with an initial burst can average more than its configured rate. Check the dispatched audit events' rollingStarts high-water mark separately.

Poll progress for preflight, running, saving, saved, evidence-limit or error. Counts are per test. Active includes scheduling and waiting inside a test. The network interval includes policy waits, dispatch, response and assertion processing. Persistence includes pinned evidence validation. Stop on first non-pass stops new work and records skipped tests. Already active plans may complete. Explicit cancellation aborts transport and queued requests. Check terminal outcomes and dispatch counts even when the user asks to stop. A cancellation cannot undo a POST.

Normal completion publishes one immutable result and matching audits. At 32 MiB the combined record is still allowed. Above that ceiling the runner stops starting more plans once the accumulated evidence is known to exceed the limit. A final exact byte check includes the envelope. Completion rejects with ExecutionEvidenceLimitError, including bytes, persisted=false, the in-memory run and matching audits. No partial history is published. Retain this private evidence in the trusted service and show a clear warning. Check fixture effects before deciding whether to approve a smaller selection. Hard termination can lose all in-flight evidence. Durable recovery and automatic retries are outside this preview.

## Historical queries

- `store.executionHistory(offset, limit)` lists up to 100 terminal metadata records, newest publication first. Open by run ID, including after replacing a suite or importing a later specification.
- `openReport(store, runId)` validates that run against its own approval, immutable revision, requests and audits. Keep the resulting model in the trusted service. The on-disk record is read as a unit. The GUI can ask for just the summary, one page or one detail.
- `report.results(filter, offset, limit)` and `report.groups(offset, limit)` return total and items. The default is 50 and the maximum is 200. Filters intersect at test level. Use operation, method, endpoint, technique, field, violation, assertion, expected selector, observed status, verdict, group, error, executed or search. A chain can match more than one operation.
- Each issue keeps a deterministic ID derived from the operation, category, assertion and target, expected and observed evidence, reason, response code, fields, violations and techniques. Use `report.results({group: id})` for members. A test may contribute to several issues. Never sum group sizes for a failure total. Redacted or truncated values limit specificity. A mismatch identifies evidence to investigate and does not assign root cause. Environment timeouts, transport errors, configuration issues, policy blocks, cancellations and unverified checks have separate categories. A timeout alone cannot establish whether the server, client or network caused the delay.
- `report.inspect(testId)` returns the approved request definition with sensitive values masked, revision references, applied rules, rationale, decisions, audit, comparisons, failed assertions, retained responses and step timings. Inspect dispatch and blocked flags to distinguish a missing response from a dependent step that never ran. Credential references and malformed input bodies are withheld. Unique fields remain placeholders in the definition, reproducible using the original run and test IDs.
- `report.exportResults()` returns versioned JSON with summary, groups and compact test rows. No raw request or response bodies. Keep exports private. Use the dimension counts for future graphs. The existing browser graphs use a different result contract.
- `report.rerunSelection()` returns assertion-failed IDs only. Show that exact list for confirmation. Call `approveFailureRerun(store, runId, confirmedIds)` to create a subset approval on the original revision. Require a fresh permit for its count and methods. To repeat the entire original selection use the original approval and a fresh permit. Both create distinct runs.

## Coverage denominators

The pinned suite defines the planning universe. Totals count tests. Steps and operation, endpoint, method, technique, affected field, field-by-technique, constraint, violation, observed status and error dimensions count request steps. Expected selectors, status comparisons, assertion issues and assertion types count checks. Observed status buckets exist only for actual responses. Verdict buckets describe the selected test results. Multiple technique and field labels overlap.

| Column | Evidence |
|---|---|
| planned | Member of the pinned suite or applicable dimension |
| generated | Carries generation provenance |
| approved | Included in this execution's approval |
| executed | At least one dispatch for a test, an actual dispatch for a step, or an evaluated check for an assertion. Legacy adapter evidence requires an observed response for execution credit. |
| passed | Confirmed pass at the corresponding level |
| failed | Actual assertion mismatch at that level |
| unexecuted | Approved but undispatched, or approved check without evaluation |

An unapproved test remains outside the unexecuted denominator. A dispatched timeout or cancellation may count as exercised without passing or failing an assertion. Skipped, suspended before dispatch and blocked steps receive no dispatch credit. The first step of a failed chain may itself have passed.

Catalogue counts separate discovered, supported, selected and omitted operations. Generation coverage recomputes per stage from retained generated inputs on the pinned version. See [probe definitions](api-suites.md#reading-the-generation-report). Pairwise measures compatible sampled positive levels, excluding negative combinations and unavailable models. A negative test can fail without exercising a positive pair. Truncated input coverage cannot establish comprehensive functional coverage.
