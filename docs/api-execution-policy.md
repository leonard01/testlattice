# API execution safeguards · experimental

The browser-independent API library accepts a saved observation or [an approved test selection](api-suites.md). The [controlled walkthrough](manual-testing/api-safeguards.md) exercises the policy with synthetic data.

## Authority

A specification supplies metadata only. The trusted harness binds an HTTP server on 127.0.0.1 and calls `authoriseFixture(server, documentPaths, operations, settings, expectedOrigin)`. The actual listening server, bound IPv4 address and port are checked again before dispatch. A copied object, a URL or an imported server definition cannot grant permission. The [five example grants](../examples/api-specifications/public/README.md) require separate server opt-ins and fresh user confirmation. Neither activates the elevated public-demo profile.

Use `store.saveProfile(scope, options)`, `listProfiles()` and `openProfile(id)` to save and reopen validated configuration. To reapply a saved record, pass its settings and scope as the fourth and fifth arguments to the trusted fixture binding. A new process must explicitly authorise its own live server. Stored settings never grant network access. Only the harness controlling the fixture can select the controlled profile. The first binding fixes target limits for the lifetime of that server. A second grant cannot raise them.

| Profile | Default concurrency | Maximum | Default requests/s | Maximum |
|---|---:|---:|---:|---:|
| standard | 2 | 5 | 2 | 10 |
| public-demo | 5 | 10 | 10 | 20 |
| controlled | 20 | 50 | 50 | 100 |

The public-demo configuration can be validated but cannot be activated. Each profile defaults to 15 seconds per request, enforces cancellation and automatic suspension and disables retries. An operation needs a matching origin, allowed method and path template, exact planned count and explicit POST permission. Views should display the target and planned count before requesting that permit. Multi-test execution additionally requires explicit bulk permission and checks the entire approved selection before sending any request. Each plan remains a single request or a POST followed by GET. The 30-second plan deadline starts at the first send attempt and includes queue waits. Generation itself does not send HTTP traffic.

Public specification reads are separate. They require exact HTTPS allowlisting, verified TLS hostname and a pinned public IPv4 address after all DNS answers pass screening. Document reads share the same process-wide queue with public runs and observations. Only one request may be active and starts must be at least one second apart. Public operations have a five-second socket limit, a ten-second deadline including DNS and queue time and a 64 KiB response limit. All tests in a selection are checked before dispatch. At most 20 independent Authors cases, one Petstore order read or one of the new examples’ approved requests can run per execution. Only DummyJSON, HTTPBin and Expand Testing can advertise both public IPv4 and global unicast IPv6. Every answer is screened and a public IPv4 destination is mandatory. IPv6 is never used for the connection. Each new observation needs consent for exactly one request. Each permitted POST body is reconstructed from the provider’s single fixed synthetic shape after equality checks and separate POST consent. HTTPBin origin and echoed headers are hidden in evidence. No captures, chains, arbitrary paths, headers or credentials can be sent. Use one process. If the operator requires stricter controls, stop until those can be met. Fixture documents use specific paths and the same target queue as operations. Import rejects redirects. Public operations reject redirects. Local operation responses retain 3xx status and applicable headers. A Location never becomes a dispatch target or a credential destination.

## Bounded scheduling

The FIFO uses a rolling one-second dispatch window and a separate in-flight limit shared across grants, observations and chained calls to the same server in the Node process. Ordering follows admission after local authorisation. Queueing and evaluation do not spend a request slot. A dispatch is counted when the HTTP request is submitted, even if the connection then fails. An abort removes waiting work or destroys the active request. Cancellation cannot undo a server-side write.

| Rule | Default and reason |
|---|---|
| Request timeout | 25–15,000 ms. The lower of the profile ceiling and request setting wins. |
| Plan deadline | 30 seconds from preflight, including queue time. This accommodates two ordinary requests without indefinite waiting. |
| Pending work | 64 queued per live target. Excess work is safety-blocked. |
| Body limits | 64 KiB each way and 16 KiB response headers. UTF-8 text or JSON only, with a maximum JSON depth of 24 and 10,000 visited values. Unsupported content is an execution error. |
| 429 | Immediately suspend new dispatch. Respect Retry-After seconds or an IMF-fixdate, with a minimum one-second hold and two seconds for absent or invalid guidance. |
| 503 | Suspend after two consecutive responses, or immediately with Retry-After. This allows one transient error. |
| Other faults | Two consecutive timeouts or three transport failures trigger a two-second hold. This reduces repeated pressure without treating an isolated connection fault as an outage. |
| Long holds | When more than ten seconds remain, terminate waiting work as safety-blocked and retain the target hold. New calls cannot shorten a valid Retry-After. No automatic retries or replays occur. |

Scheduling is process-local. Running multiple controller processes against the same target is outside the supported model. Timers and live authorisations are not restored after restart. Suspensions block future dispatch, while already-sent requests can finish.

## Evidence and storage

`store.listAudits()` and `store.audit(id)` expose immutable decisions. Approved runs use the same ID as the audit. Observations return an audit ID. Preflight denials are recorded even when the caller receives an exception. Each record includes the API revision and request IDs, live scope and profile when available, requested budget, POST permission, effective timeouts, times, dispatch counts, waits, response metadata and failure codes. The approved history carries redacted response data and assertion comparisons. Manual observation audits retain metadata only. For new approved executions one immutable file publishes the whole result and its per-test audits together. An interruption before publication can lose both. Standalone observations, preflight denials and historical records remain readable.

Basic values come from a transient resolver. No raw query values, body fields, credentials, resolved paths or cookie contents are copied to audit records. Use the profile's `sensitive` names for additional headers or fields. Authenticated values are withheld from response evidence and captures. Use synthetic data only. Heuristics cannot identify arbitrary secrets in free text. Saved request definitions are private input data, so never type credentials into request literals.

Unsupported validation is unverified and stops a dependent request. Confirmed violations fail even when other rules are unknown. Exact responses take precedence over class selectors and default. Old evidence without a per-assertion verdict remains readable. Safety blocks, execution errors, unverified cases and cancellations cannot pass.

Eligible original document bytes are stored once in the immutable import record, separately from the normalised workspace returned by the library. Maximum 1 MiB per document and 8 MiB of original input per API, before base64 encoding. The original hash, format, source and disposition survive reimport. Files containing detected sensitive material, examples or escaped Unicode are conservatively withheld. No byte-equivalence claim is made for normalised data. This is private local storage, not encryption. The review archive excludes all local workspace files.
