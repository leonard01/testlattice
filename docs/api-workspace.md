# API Testing preview · v0.5.0

Open **API Testing** from the review server. The [warehouse walkthrough](manual-testing/api-workspace.md) uses synthetic data and requires no provider key. Keep the review server on loopback in a trusted, single-user environment. Keep the output directory private.

## What is saved

- Import a Swagger 2.0 or OpenAPI 3.0 JSON/YAML file up to 1 MiB, select a listed Petstore document URL, or choose **Register API** for manual authoring. URL import makes a separate document request. Review warnings, base URL, fields and supported operations. Import grants no execution rights.
- **Save settings** retains a generation configuration. **Generate tests** saves the settings and draft. Complete selects all supported strategies within the budget. Advanced settings retain the seed, variance and combination mode. Review the [generation limits](api-generation.md) and missing probes even at 5,000 cases.
- In **Review**, search and filter the catalogue or pick cases across pages. A selection takes priority over the filters for catalogue actions. Check the suggested group and preview before applying. Clear filters and selection before approving the entire suite. Add multiple rules to compare them. Resolve conflicts or exclude cases before applying. Individual decisions and documented expectations are protected. Approval omits unresolved cases. Unsupported operations stay outside generation.
- Open a case to view rationale, requests and assertion sources or edit one step. Applied changes create revisions. Undo creates a further draft revision where available. Undo handles are temporary and bounded. Unapplied form edits, previews, selections and transient observations do not survive a reload. **APIs → Saved APIs → Open** resumes saved suites and approvals.
- **Request builder** accepts GET or POST paths, parameter/header arrays and JSON. Save first. Sending one observation requires its own permission. Selecting a suggestion copies a check for explicit review. **Create test** saves a draft. For a POST followed by a GET, first save the GET with a path parameter. Choose it under **Verify with a saved GET** and supply a response pointer, captured type, parameter name and expected GET status. The follow-up runs only under an approved execution.
- Use synthetic data only. Never type secrets into request fields. Optional local Basic references use the server process's TESTLATTICE_FIXTURE_USER and TESTLATTICE_FIXTURE_PASSWORD for the controlled fixture. These values are not returned as editable fields.
- **Approve** pins the eligible selection. **Execute** separately requires the displayed target, count and any POST permission. One active suite per review server. Cancellation stops further work and retains available outcomes. There are no automatic retries. A process crash can leave an incomplete run without a published result. Check History before making a new execution decision.
- **Results** uses the [historical report](api-results.md). Failure groups describe similar observations. Inspect the redacted evidence before inferring a cause. A selected rerun makes a separate selection on the historical revision and needs fresh permission. Exported JSON contains compact results. Preserve the original store for detailed inspection. An evidence-limit or publication error means a complete report cannot be assumed.

## Public demonstration

Public operation execution is off by default. Only with permission for a single read, start the server with TESTLATTICE_PETSTORE_READ=1. Use the [Petstore v3 contract](https://petstore3.swagger.io/api/v3/openapi.json) and base https://petstore3.swagger.io/api/v3. Use GET /store/order/{orderId} with the single path parameter orderId set to numeric 1. Inspect and authorise the exact target and one request. Data and availability can change. Do not assume a successful response.

This grant excludes public bulk runs, caller headers, credentials, bodies, POST, redirects and other operations. HTTPS uses a checked public IPv4 address, normal TLS validation, a 64 KiB response cap, five-second timeout, one concurrent request and one request per second. The elevated public-demo profile stays disabled. Use the local warehouse for scale. See [execution policy](api-execution-policy.md).

## Implementation boundary

The local workbench delegates to existing TypeScript import, generation, suite, approval, execution, audit and reporting services. The browser requests 25 catalogue or result rows at a time and fetches details on demand. The service still materialises revision and report data. Generation has an indeterminate progress indicator. The server remembers the synthetic fixture port for restart and checks the actual listener before dispatch. A port conflict must be resolved before resuming an old target. No other local service is authorised by a matching URL alone.

Independent review should check action clarity, approval isolation, totals against audits, redaction, recovery, and large-suite behaviour before graduation. This preview does not combine browser and API execution or add profiles, AI diagnosis or a database runner.
