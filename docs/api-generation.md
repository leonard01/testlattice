# Deterministic API generation · experimental

## Reading a generated result

A structurally valid request satisfies the supported machine-readable constraints. Prose such as a size syntax, relationships between inputs, the existence of a resource or a logged-in session can still make it unusable. A policy-derived 400 or 422 records your decision about an unmapped violation. It does not establish the provider's intent. Review warnings, expected statuses and applicable assertions before approving a revision. Approval eligibility does not grant network access. Public execution is restricted to separately authorised operations and synthetic inputs.

Under partial verification, a supported response schema is checked against the actual status. Unsupported checks remain disclosed. For a media-only result the assertion checks a single concrete Content-Type against the applicable documented alternatives. A supported selector or default can narrow those alternatives. A missing, repeated, malformed or contradictory header fails. An unresolved HTML versus JSON choice still needs review. JSON syntax and applicable schema checks still run for JSON. A matching image or XML type says nothing about the contents. No image decoding or media version parameter comparison is performed.

Reimport the source and regenerate to pick up new format and contextual privacy metadata. Old revisions stay pinned. Confidential response names and schema annotations guide redaction even on unexpected statuses. Unstructured evidence can be suppressed. This is a bounded classifier, not general credential management. Use synthetic fixtures only.

### Accepted preview limitations

Coverage-first allocation (#434), prose and dependent constraints (#435), stronger functional response oracles (#436), resource, session and authentication prerequisites (#437) and refined severity and constraint applicability (#438) remain deferred. In particular, generated image dimensions can satisfy a string schema yet violate the prose format. Success statuses alone cannot establish a valid login or correct resource. Case counts and approval counts do not measure complete functional coverage.

Use the [offline walkthrough](manual-testing/api-generation.md) with Node 22. Continue with [suite review and controlled execution](api-suites.md). See the [API workspace](api-workspace.md) for the browser workflow. Community and domain profiles remain outside this increment.

```ts
import {saveConfiguration} from "./api/generation/config.js";
import {generateSaved} from "./api/generation/generator.js";

// Start from a saved workspace and one imported specification.
const saved = await saveConfiguration(store, apiId, revision, {
  name: "Warehouse complete", seed: 27, limit: 1000,
  techniques: "complete", variance: "high", combinations: "pairwise",
});
const batch = await generateSaved(store, apiId, saved.revision, specId, saved.config.id);
console.log(batch.report, batch.elapsedMs);
```

The caller supplies a trusted local store. Choose the included endpoints on the specification before saving the source revision. To reuse a configuration after restart, read its ID from `workspace.configurations`. Pass the current saved workspace revision to the next generation call. A pure `generate(spec, config)` call returns the proposed requests, suite and summary without saving them. Neither route resolves secrets, approves tests, contacts a service or invokes a model.

## Configuration

`selection(config)` returns the enabled techniques and an `individualDisabled` flag. Complete Run selects all seven strategies and disables individual overrides. In manual mode supply a nonempty array of distinct technique IDs. Variance limits alternatives per field to one, three or six for low, medium and high. Required omissions and wrong-type probes have priority, followed by seeded selections. Explicit boundary probes have a separate stream.

| Technique ID | Candidate rule |
|---|---|
| happy | One representative request |
| negative | A representative violation for each field that permits one |
| happy-variance | Schema-valid alternatives and compatible combinations |
| negative-variance | A single fault with varied otherwise valid inputs |
| boundary | At and around documented number, length, collection and multiple constraints |
| status | Representative success and negative requests for status review |
| focused-negative | Isolated invalid field changes against the representative input |

Representative mode varies one field at a time. Pairwise adds pairs of compatible field levels. Exhaustive traverses the finite chosen levels lazily up to the cap. A parent replacement cannot be combined with a child edit. For arrays the model varies cardinality and, where available, the first item. The pattern sampler supports a small set of bounded templates. Every candidate value is checked against the existing supported schema validator. Missing constraints cannot establish a rule. Unsupported features and unrepresentable inputs produce review flags or gaps.

## Operation evidence

An import records versioned review evidence on operations that need it. Security scheme definitions alone supply no access requirement. An operation inherits top-level security unless it overrides it. An empty list removes the requirement and an empty alternative permits anonymous access. Required access and omitted protected parameters remain independent blockers. Never supply secrets to resolve them.

The generator checks the values present in each case. Omitting an optional parameter can remove its unsupported constraint. Required fields, protected inputs and unsupported responses still need review. A status edit cannot validate an unresolved response reference, unsupported media or an unsupported schema on the selected status. Version 1.0.3 identifies the revised rules for affected catalogues. Plain generation and int32 boundary cases retain their established versions.

A documented success can remain a candidate while approval is blocked. A GET with path parameters and a documented 404 prompts for evidence that the resource exists on a positive case. This is a bounded signal. Other operations can also have implicit data dependencies. A sampled value tells you nothing about which records exist. Confirm known test data in **Configure step 1** only when you have independent evidence. Editing the request clears that confirmation.

The catalogue retains advisory warnings about other formats and server configuration. Unknown request constraints and unsupported success schemas still block approval. Re-import the original file and generate a new suite to benefit from scoped review. Older catalogues with unclassified warnings stay conservative and historical revisions are never migrated in place.

## Reproduction and interpretation

- The input digest covers the generator version, specification ID, revision, content digest, selected normalised operations, catalogue warnings and configuration including seed. Suite, test, request, step and assertion IDs are derived deterministically. Elapsed times are kept outside the definitions. A fresh import gets a separate revision identity.
- The suite records the configuration snapshot, selected operations, source digest, revision and generator version. Tests link to the operation, field changes, constraints, technique tags and oracle rationale. Inspect the request itself for the concrete values. No business rules come from endpoint or field names.
- A supported positive with one documented success selector receives a documented status assertion and a response schema check where available. Multiple successes, missing expectations or unsupported rules require review. A list of possible client errors cannot tell us which error a particular mutation must cause. Negative drafts therefore need explicit expectations before approval. Approval and authorisation are separate. See [execution safeguards](api-execution-policy.md).
- Selection rotates across operations and techniques. A shared semantic key normalises JSON object order, header case, non-body wire values, parameter order and assertion order, while preserving JSON types, absent bodies and array order. Repeated cases merge technique and field tags. Distribution counts overlap. The duplicate count covers examined candidates only.
- The case cap is 1 to 5,000. The search is bounded by field and sample budgets, at most 60,000 candidate visits and a 26 MiB generated-data budget. The store still enforces its 32 MiB workspace revision limit. Reported gaps distinguish missing or inapplicable combinations from covered operations. Generation never pads the suite to meet a quota.
- A saved batch uses one atomic workspace append. Repeating it unchanged reuses the saved batch. A manual edit colliding with the same batch stops regeneration. A different configuration creates a distinct batch. No automatic overwrite or execution occurs. The 5,000-case capacity fixture also measures suite loading and filtering. See [how to interpret the generation report](api-suites.md#reading-the-generation-report).
