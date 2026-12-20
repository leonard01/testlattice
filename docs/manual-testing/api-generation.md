# Group E · offline generation acceptance

Use the review checkout, Node 22, npm and a local temporary directory that supports hard links. The scripts use local synthetic files. No credentials, browser, GUI or running API service are needed. The declared warehouse URL is metadata only.

1. From the project root run `npm ci --include=dev` and `npm run build`. Expect a successful build including `dist/api/generation/generator.js`.
2. Run `node scripts/demo-api-generation.mjs`. It imports `tests/fixtures/api/generation.yaml`, saves the **Warehouse complete** configuration, generates once and opens a fresh store. The configuration uses Complete Run, High variance, Pairwise, seed 27 and limit 1,000.
3. Inspect **Generation fixture** for the version, source digest, saved configuration ID, input digest and import duration. Each fresh demo uses an isolated workspace and a new specification identity. Compare deterministic definitions using the same stored revision.
4. In **Generation demo** expect 1,000 cases, 1,000 distinct requests, six selected and covered operations, all seven technique names and zero runs. Check the number marked for review, removed duplicates and gaps. Technique counts overlap. A cap warning means more distinct cases were available.
5. In **Generation example** check the method, path, strategy, rationale, generator version and references. The demo exits zero only after independently counting requests from the reopened workspace and checking that it created no approvals, audits or runs. It cleans up the temporary data.
6. For targeted automation after the build run `node --test tests/unit/api-generation.test.mjs`. Expect repeat generation to reuse unedited definitions, edits to be protected, ambiguous cases to require review and independent capacity checks up to 5,000. Only the separately approved integration case sends a generated request to a loopback fixture.
7. For the concurrent suspension check run `node --test --test-name-pattern="API R06" tests/unit/api-safeguards.test.mjs`. Expect four controlled arrivals across two grants. The first two overlap. Both remaining calls wait until the Retry-After hold has elapsed. No public service is involved.

If a check differs, record the commit, Node version, step, generated counts, safe summary lines and elapsed times. Keep private source material, raw workspaces and credentials out of reports.
