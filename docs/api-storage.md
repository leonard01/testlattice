# API definitions and local history

The experimental TypeScript library now supports [specification import and controlled fixture requests](manual-testing/api-import-and-requests.md). The [offline generator](api-generation.md) builds suites from selected operations. [Suite review](api-suites.md) records scoped decisions and protects approved versions. The [API workspace](api-workspace.md) delegates to these services on the local review server. The [graphical testing workflow](manual-testing/graphical-library.md) remains available. No API feature is part of the v0.4.0 release.

## What gets saved

`createApiStore(root)` takes a trusted application data directory. It stores schema version 1 JSON in a separate `api-workspaces` directory. Existing browser definitions contain UI steps, page identities and browser evidence. The browser catalogue cannot safely interpret HTTP request graphs. There is no conversion of saved browser tests, no rewrite of their history and no mixed-suite execution.

| Operation | Contract |
|---|---|
| `save(workspace, expectedRevision)` | Explicit author edit. Use zero for a new API and the exact stored revision for a replacement. IDs are lower-case UUIDs. Each revision contains a complete coherent API definition. |
| `list()`, `open(id, revision?)` | Discover current IDs and revisions. Omit the revision for the latest one. A corrupt or unknown version fails closed. |
| `appendGeneration(id, revision, suite, requests)` | Commit a new generated suite and its requests together. Supply new identities for the new batch. A collision rejects the whole operation. Existing manual edits survive. This method accepts definitions prepared by a caller. |
| `approve(id, revision, suiteId, testIds)` | Bind a nonempty selection to the exact immutable revision and its digest. Missing assertions, pending reviews and unconfirmed inferences or observations block approval. |
| `listApprovals()`, `approved(id)` | Resolve the original definitions. Only the returned selection is approved. Approval gives no permission to contact a target. |
| `recordExecution(result, audits)` | The runner validates matching approval, revision, test order, request references, budget, outcomes and counts before publishing one combined record. Use `history(id).audits` after awaiting history. |
| `recordRun(result)`, `listRuns()`, `history(id)` | Store a terminal result once. Reopen the pinned definitions and recorded observations, even after later edits. The caller must supply one verdict for each selected test. |

A workspace pins specification identity, source metadata and digest, generation settings and seed, requests, suites and per-test provenance. Imports retain a normalised catalogue, warnings, revision and source digest. The immutable import record privately retains eligible original bytes once. Use `original(apiId, workspaceRevision, specificationId)` to check the pinned SHA-256 and recover them. The catalogue records format and retention disposition. Ordinary workspace reads, approvals and history exclude the bytes. Keep your own copy of documents marked sensitive, over quota or imported before retention was supported. The current chain contract permits one step or a POST followed by a GET. Capture references may only refer to earlier steps in the same test. Raw responses, resolved secrets and captured values belong to the transient context. Evidence retains approved IDs, status codes, timings, sizes and assertion outcomes. Fixture runs also retain redacted response data, expected and actual values, typed errors and the dependent step ID when blocked. Coverage rows distinguish a planned step from a recorded status. They do not calculate coverage percentages.

## Persistence and limits

Each write uses a unique staging name, flushes the complete JSON and publishes via a same-directory hard link. Competing writes to the same immutable name cannot replace one another. An interruption can leave an ignored staging file. Use a local filesystem with hard-link support. Unsupported filesystems fail the write. There is no automatic pruning or cross-machine synchronisation. Each record is limited to 32 MiB, with up to 5,000 tests per suite. These are storage bounds, not throughput measurements.

Use synthetic values only. Basic authentication is represented by a credential ID and revision. The schema rejects common credential fields and inline authorisation values. It cannot identify every possible secret in user text. Treat the workspace as private. A digest checks consistency with an approval, without protecting against deliberate rewriting of the whole store.

## Contract checks

See the [storage checklist](manual-testing/api-storage.md) and [automated examples](../tests/unit/api-storage.test.mjs). The examples supply synthetic terminal outcomes directly. The [fixture integration tests](../tests/unit/api-execution.test.mjs) check target authorisation, HTTP calls, assertions, persisted outcomes and redaction. The storage checks establish structural consistency only. See [execution safeguards](api-execution-policy.md) and the [controlled acceptance script](manual-testing/api-safeguards.md) for profile, audit and runtime checks.
