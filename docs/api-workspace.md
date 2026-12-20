# API Testing preview · v0.5.0

Open **API Testing** in the current review tab. Return to Discovery, Test Management, Run Tests or Reports using the common sidebar. Navigation never grants permission. Return to a running execution through **Active execution**. The [warehouse walkthrough](manual-testing/api-workspace.md) uses synthetic data and requires no provider key. Keep the review server on loopback in a trusted, single-user environment. Keep the output directory private.

## What is saved

- Import a Swagger 2.0 or OpenAPI 3.0 JSON/YAML file up to 1 MiB, select a listed Fake REST API or Petstore document URL, or choose **Register API** for manual authoring. URL import makes a separate document request. Review warnings, base URL, fields and supported operations. Import grants no execution rights.
- **Save settings** retains a generation configuration. **Generate tests** saves the settings and draft. Complete selects all supported strategies within the budget. Advanced settings retain the seed, variance and combination mode. Review the [generation limits](api-generation.md) and missing probes even at 5,000 cases.
- In **Review**, search and filter the catalogue or pick cases across pages. A selection takes priority over the filters for catalogue actions. Check the suggested group and preview before applying. Clear filters and selection before approving the entire suite. Add multiple rules to compare them. Resolve conflicts or exclude cases before applying. Individual decisions and documented expectations are protected. Approval omits unresolved cases. Unsupported operations stay outside generation.
- Select a case by name for an individual review. **Approve this case** keeps catalogue context. **Review approval** shows the filtered or explicit selection, exclusions, representative requests and decision sources. Cancel discards queued rules. If a preview expires, dismiss it and check the latest revision.
- Bulk checks combine a status with optional body checks on eligible generated cases. Exact and contains compare decoded strings. JSON assertions use a pointer and typed value. Empty HTTP body tests absence at the root, distinct from JSON null or an empty string. Advanced contracts include headers, schema, timing, type, number and array length. Unknown inputs, unsupported response constraints or uncertain legacy provenance can require reimport and regeneration. A status alone cannot clear them.
- High deviations are conflicts with an applicable documented selector. Review and acknowledge them before approval. A Warning is heuristic. Info marks uncertain mappings. Success response alternatives do not assign errors to invalid inputs. A passing test can disagree with the contract. Warnings compare pinned evidence and never change verdicts.
- Open a case to view rationale, requests and assertion sources or edit one step. Applied changes create revisions. Undo creates a further draft revision where available. Undo handles are temporary and bounded. Unapplied form edits, previews, selections and transient observations do not survive a reload. **APIs → Saved APIs → Open** resumes saved suites and approvals.
- **Request builder** accepts GET or POST paths, parameter/header arrays and JSON. Save first. Each observation consumes fresh consent, including failures. Confirm POST separately. Even GET may have side effects. Observations are individual only. The latest accepted evidence links a redacted status, timestamp and audit to the saved step. Unapplied observations remain separate from execution. Selecting a suggestion copies a check for explicit review. **Create test** saves a draft. For a POST followed by a GET, first save the GET with a path parameter. Choose it under **Verify with a saved GET** and supply a response pointer, captured type, parameter name and expected GET status. The follow-up runs only under an approved execution.
- Use synthetic data only. Never type secrets into request fields. Optional local Basic references use the server process's TESTLATTICE_FIXTURE_USER and TESTLATTICE_FIXTURE_PASSWORD for the controlled fixture. These values are not returned as editable fields.
- **Approve** pins the eligible selection. **Execute** separately requires the displayed target, count and any POST permission. One active suite per review server. Cancellation stops further work and retains available outcomes. There are no automatic retries. A process crash can leave an incomplete run without a published result. Check History before making a new execution decision.
- **Results** uses the [historical report](api-results.md). Failure groups describe similar observations. Inspect the redacted evidence before inferring a cause. A selected rerun makes a separate selection on the historical revision and needs fresh permission. Exported JSON contains compact results. Preserve the original store for detailed inspection. An evidence-limit or publication error means a complete report cannot be assumed.

## Resolving generated cases

Open **Why cases need review** to see overlapping counts. Filter by endpoint and open **Review** to see the request, affected fields, documented alternatives and current blockers. In **Suggested group**, an endpoint's **Unmapped violation** or **Ambiguous success** group contains only cases waiting on that decision alone. Inspect the matched cases, exclude exceptions, preview an explicit status and apply only if the expectation fits every remaining case. The selection is a convenience. No error mapping is inferred. See [operation evidence](api-generation.md#operation-evidence) and the [offline checklist](manual-testing/api-final.md).

Operation details show whether security is inherited or declared directly. A public case outside the allowlist is labelled design only. Bound requests with a required access scheme or omitted protected parameter cannot use observation or execution. Where several violations need the same status, use an endpoint group or a narrower group for a field and violation. Check the preview before applying.

Choosing **History** during a result filter shows **Opening history…** while it waits for the outstanding read, then opens the saved runs. Repeated clicks during that read share a destination. Open the original run to inspect its pinned revision.

## Controlled item example

**Import item demo** starts another loopback listener under the standard profile. Its two operations are POST /items and GET /items/{id}. The first valid creation saves item 17. A subsequent valid POST replaces it. Restart the review server to clear this synthetic record. The saved literal GET stays selectable. Each dependent copy has its own request identity bound to the POST capture and appears only within the chain. A failed prerequisite suppresses the GET. Use the [walkthrough](manual-testing/api-workspace.md) to test the dependent read. File import never grants arbitrary network access.

## Public demonstration

Open **Example APIs and import help** or use the [example folder and provenance](../examples/api-specifications/public/README.md). The file picker accepts a local snapshot. A listed URL imports the current online document. The saved revision shows the source and digest. Neither grants execution rights.

- Fake REST API · [official project](https://github.com/kasuken/fakerestapi) · [Swagger UI](https://fakerestapi.azurewebsites.net/index.html) · [current JSON](https://fakerestapi.azurewebsites.net/swagger/v1/swagger.json)
- Swagger Petstore v3 · [official project](https://github.com/swagger-api/swagger-petstore) · [Swagger UI](https://petstore3.swagger.io/) · [current JSON](https://petstore3.swagger.io/api/v3/openapi.json)

With permission, enable `TESTLATTICE_FAKEREST=1` for independent Authors GETs with IDs 1–10 and a single accepted synthetic POST shape. The provider echoes the model without storing it. Select at most 20 requests. For Petstore, `TESTLATTICE_PETSTORE_READ=1` allows only one order read with numeric ID 1. No credentials, extras, dependency chains, retries or redirects. The server shares one public slot and one start per second. See [policy](api-execution-policy.md) and [manual steps](manual-testing/api-public.md).

Generation understands the reviewed versioned JSON media type. Fixed signed int32 boundaries are available for integer inputs without declared min/max or enumeration (generator 1.0.1). Existing bounded inputs keep their earlier behaviour. A valid type cannot establish an ID exists. Negative and extreme cases remain design-only outside the exact execution policy. Check unsupported media, methods, incomplete coverage and unresolved outcomes.

### What was exercised

The authorised [Chromium exercise](https://github.com/leonard01/testlattice/actions/runs/50630675646) at `c2f16a2` imported the original v1 JSON on 20 December 2026 at 13:24 UTC. It found 27 operations. With the two Authors templates selected, complete mode and a 48-case budget, 27 cases needed review and 12 had boundary tags. Tags overlap. No generated batch went to the provider.

Two independent template-based tests used fresh observations and explicit assertions. GET /api/v1/Authors/1 returned 200 with id 1 (71 bytes, 470 ms). POST /api/v1/Authors returned 200 with the synthetic author unchanged (59 bytes, 473 ms). Both checked status, field existence and a specific value. The creation convention of 201 differs from the documented 200. The separate 201 demonstration stayed unapproved. The four dispatches, including observations, were at least 3.05 seconds apart. Nothing was read back as proof of a write. The Petstore snapshot was imported offline.

This was a single explicitly authorised exercise. Normal CI uses controlled fixtures. Independently recheck provider permission, contract and availability before any further demonstration.

## Implementation boundary

The local workbench delegates to existing TypeScript import, generation, suite, approval, execution, audit and reporting services. The browser requests 25 catalogue or result rows at a time and fetches details on demand. The service still materialises revision and report data. Generation has an indeterminate progress indicator. The server remembers the synthetic fixture port for restart and checks the actual listener before dispatch. A port conflict must be resolved before resuming an old target. No other local service is authorised by a matching URL alone.

Independent review should check action clarity, approval isolation, totals against audits, redaction, recovery, and large-suite behaviour before graduation. This preview does not combine browser and API execution or add profiles, AI diagnosis or a database runner.
