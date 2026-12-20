# Review and run API suites · experimental

The TypeScript service works with [saved generation batches](api-generation.md). Use the [controlled checklist](manual-testing/api-suites.md) to reproduce the review and isolation checks. There is no API editor screen or HTTP endpoint in this preview.

## Review path

Open the latest definition with `openSuite(store, apiId, suiteId)` from `src/api/suite.ts`. The read model and every preview belong to one revision. Reopen after each save or approval. Previously approved selections always resolve through their original revision.

1. Read `view()` and `suggestions()`. Show the unresolved and bulk-eligible counts first. Offer the largest violation groups and relevant endpoints with their documented response selectors. A selector is a possibility, never a decision about the correct error for an input.
2. Ask for an explicit exact HTTP status. For example, the fixture author may choose 400 for omissions. Use `expectations([{scope:{violation:"required omission", state:"unresolved"},status:400}])`. Display matched, changed, protected, conflicting and remaining counts. Inspect sample IDs and allow exclusions before confirming.
3. Call `cancel()` to discard the preview or `apply()` once to save a new revision. An empty, conflicting, cancelled or stale preview cannot apply. Keep the returned undo handles in order until approval. Undo in reverse order, creating another revision. A different current definition or an approved current selection prevents rollback. Closing the client loses these in-memory handles. Historical revisions survive.
4. Reopen and narrow by method and endpoint for exceptions. Use an explicit remaining-case decision only if the same expectation is justified for every remaining match. Resolve protected cases individually.
5. Preview `approval(scope)`. Show ready IDs, unresolved count, target, request count and whether POST is needed. Calling `approve()` pins only the ready IDs, rejecting an empty selection. The lower-level store rejects any explicit approval containing unresolved cases. Execution requires a separate permission.

For the later GUI, put these actions in order from generation summary to review, approval and run. Default to unresolved cases during configuration. Keep field, technique, selection and exclusions under advanced filters. Show the decision source, conflicts and retained values before confirmation. Keep the target, request total and modifying actions visible at execution. Never infer a status from a field or endpoint name.

## Selection and history

The same scope applies to viewing, expectations, removal and approval. An empty object selects the suite. Filters intersect. Use `method`, exact template `endpoint`, `technique`, `field` (such as `body/quantity`), `violation`, `search`, `state` (unresolved, eligible or approved), `ids` and `exclude`. Technique, field and violation must match a common variation. Search covers names, methods, endpoints and tags. Chains group by their first request. Use `view(scope,{offset,limit,collapsed})` with up to 200 rows and group keys such as `POST /items`. Collapsing and paging affect display only. Present the total selection across pages.

- `inspect(id)` returns detached requests, steps, assertions and generation provenance. `edit(id,{step,request,checks,isolation})` uses a zero-based step, defaulting to the first. A changed request gets a new ID and needs review. Explicit checks replace non-documented checks on that step. Documented checks remain. `remove(scope)` removes selected tests in a new revision and leaves the request library intact.
- Up to 64 rules per preview and 256 stored rules per suite. Only unedited generated single requests lacking an oracle can receive a new bulk status. A valid companion edit in a negative combination is not itself a violation. Existing documented or individual checks, manually edited requests and chains are protected. Disagreeing applicable choices, including a different prior bulk status, prevent the entire save. Use exclusions, undo or an explicit individual edit. Equal choices merge without duplicate assertions.
- Assertions retain their origin. Human decisions identify the source as individual or bulk, the decision revision and applicable bulk rule IDs. The suite retains the exact predicates, exclusions and status for each applied rule. Decisions apply to the pinned selection once. They are never automatically applied to future generation.

## Reading the generation report

`generateSaved(...).report` describes generated inputs. Use `report.budget` for known omitted operation/technique combinations and streams that were still active at cutoff. Those streams may include duplicates. No total unvisited candidate count is inferred. The generation snapshot stores the original truncation flag, configuration, seed, version, digest, distribution and gaps. `editor.coverage()` recomputes the following dimensions for retained generated requests. Manually changed requests are excluded. Review counts refer to the current tests.

| Dimension | Numerator and denominator |
|---|---|
| Operations | Represented method/template pairs among selected supported operations |
| Fields | Fields explicitly tagged by a variation among fields modelled per operation |
| Constraints | Observed violation types, required omissions, enum member or boundary probes among modelled required, type, enum, format, pattern, numeric, length and item rules |
| Techniques | Represented operation/technique pairs among selected operations times enabled strategies. Gaps include inapplicable strategies. A represented strategy may still be truncated. |
| Pairwise | Distinct pairs observed in happy and happy-variance requests among compatible field pairs and their base and sampled valid levels, including optional omission. Ancestor/descendant combinations are excluded. Negative combinations are outside this denominator. |
| Review and omissions | Unresolved cases, unsupported catalogue warnings, omitted scenarios and budget truncation are separate. Missing-key examples are limited to 100 per dimension. |

Pairwise measurement reports complete, incomplete, unknown, not requested or not applicable. A missing model or excessive measurement work prevents a completeness claim. These figures measure generated probes. They cannot establish execution, assertion success or business functionality.

## Execution and isolation

See [execution and reporting](api-results.md) for live counts, cancellation, history, filtering, coverage, reruns and explicit evidence-limit handling.

Use `executeApproved(store, fixture, approval.id, permit, options)` under the [existing safeguards](api-execution-policy.md). Require the exact target and sum of chain lengths. Require `allowPost: true` for POST and `allowBulk: true` for multiple tests. A shorter filtered run needs its own approval. No public operations, automatic retries or external cleanup.

Independent workers share the target rate and concurrency gate. Within one test, captures are typed, private to the chain and available only after successful checks. A failed prerequisite stops its dependent step. The result keeps the original failure and identifies the blocked step. Missing captures, assertion failures, unverified checks, execution errors, safety decisions, skipped results and cancellations cannot pass.

Set `isolation.resource` to serialize entire chains using the same resource and origin within this process. For unique POST data only, set `isolation.uniqueBodyField` and the exact top-level literal `{{run-test-id}}` in the named field. A linked operation must declare a compatible field. A deterministic UUID derived from run and test IDs replaces only that literal at dispatch. Leave isolation unset for intended duplicates and boundaries. Use safe response identifiers to locate created items. Reset only a fixture you control, outside the generator. Supply any prerequisites explicitly.

One immutable file holds each terminal run and its per-test audits, including cancellations. Use `(await store.history(runId)).audits` or `store.audit(runId,testId)`. A single test also accepts the run ID alone. Legacy runs, observations and denials retain their previous formats. The 32 MiB record cap applies to the combined evidence. Split large-response selections into smaller approvals. A hard process stop before publication can lose the entire in-flight record, including evidence of requests already dispatched. Check fixture state before attempting another run.
