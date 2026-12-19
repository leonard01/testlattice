# Conditional testing in v0.4.0

Start with [one approved test and two stock states](examples/06-graphical-stock.md). For **In stock**, choose **checked**. Existence only tells you whether the control is on the page. Use **Add condition** for another observation and **Add group** for nested AND/OR logic. Insert an inner IF on an arm for a further decision. Inspect both arms in the standard view and change the structure in the builder.

## Execution and compatibility

A conditional graph uses schema version 2. A signed approval and its instruction pool both carry version 2. The CLI and linear editing endpoints do not accept this program. The review server verifies the complete envelope before reconstituting runner instructions. The graph, dependency pins, resolved bindings and instruction identities are signed together. Ordinary linear graphs remain version 1. Unsigned older approvals are inspection-only. Draft metadata keeps the existing concurrency protocol.

## Authoring and validation

An IF owns exactly two labelled outputs and a distinct two-input Join. A direct edge represents an empty arm. The builder maintains both edges, including while inserting or deleting nodes. Removing an IF removes its enclosed region after confirmation. Use the plus controls for structural edits. Free wiring, page grouping, copying and moving a step in execution order are linear-only tools. Dragging changes layout alone. Standard editor presents the complete read-only tree. Reopen a working copy in the builder to make changes.

Validation traverses every vertex in nested region order. Duplicate identities, cycles, cross-links, orphan nodes and incomplete connections fail. The validator carries the actual page after each step or expanded flow. A Join requires identical incoming pages. It inherits assertion coverage only when every input has it. End requires coverage. IF observations never count. Next-step waits and new-text assertions need unambiguous adjacent steps and cannot span a fork or merge.

Limits include 500 graph nodes, 100 canonical instructions including Start across both arms, three nested IF levels, three levels of logical groups including the root and ten leaves per IF. Sequential IFs do not consume nesting depth. No loops, parallel branches, credentials, code expressions or provider calls. The same restricted context runs all selected instructions. A shared continuation is stored and executed once.

## Read-only observations

Choose an existing, non-credential saved element on the active page. Pin its page, saved revision, identity and selector through validation and approval. Runtime single-element probes recheck the reviewed fingerprint. Position-only targets and missing identity evidence are excluded. Page URL checks use no element.

| Observation | Rule | No match |
|---|---|---|
| exists / not exists | Exactly one matching reviewed element / zero | FALSE / TRUE |
| visible / not visible | Positive bounding box and computed visibility visible / inverse | FALSE / TRUE |
| text equals / contains / excludes | Case-sensitive DOM textContent, exact equality or literal substring, retaining spaces. Empty substring unsupported | ERROR |
| URL matches | Exact current URL after resolving the expected path against the approved page. Same origin only | Page drift stops execution |
| count | Cardinality of the pinned CSS selection, including duplicates. Compare against integer 0–9999 with =, !=, <, <=, > or >= | Compare zero |
| enabled / disabled | Native disabled state plus inherited aria-disabled or inert | ERROR |
| checked / unchecked | Definite native or ARIA checkbox state | ERROR |
| input value | Exact value of a supported text/search input or textarea. Empty and whitespace values are distinct | ERROR |

Multiple matches are ERROR except for count. Unsupported states, identity drift, protected controls, excessive text, invalid selectors and browser failures stop evaluation. Text and value evidence is limited to 2,000 characters. Use only public synthetic data. Pattern checks do not reliably classify arbitrary sensitive text. No browser screenshots or traces are retained by this execution path.

Immediate takes one sample with a 1.5-second technical ceiling and no implicit locator wait. Timed checks use a single monotonic 1, 3, 5 or 10 second budget. Each poll evaluates groups left to right until AND finds FALSE, OR finds TRUE or an error occurs. Re-sample after up to 100 ms on FALSE. Return TRUE immediately, otherwise use the last complete FALSE at expiry. Expiry without a complete sample is ERROR. Evidence describes the decisive sample and total elapsed time. Cancellation stops the run.

## Results

A successful verdict requires a finished selected path and passing assertions. Only observed TRUE and FALSE edges count towards coverage. An edge selected before a later failure still counts. Errors have their own count. Coverage is the number of distinct exercised outcomes divided by twice the number of IFs for the exact revision, across retained completed runs with authenticated evidence. It is neither a count of all possible paths nor proof of correctness. History retention and deletion can reduce coverage.

An opposite choice proves a branch was not taken. An unresolved choice leaves its descendants unknown. A known continuation after failure is skipped. Short-circuited leaves are not evaluated. See [manual acceptance](manual-testing/conditional-testing.md).
