# Controlled API safeguards acceptance

Use a fresh checkout of the review candidate and Node 22. Use a local temporary filesystem that supports hard links. There is no GUI or provider setup. The script starts its own isolated servers at `http://127.0.0.1:<assigned-port>`. No external operation host, token or user workspace is required.

1. From the project root run `npm ci --include=dev` and `npm run build`. Expect a clean build.
2. Run `node scripts/demo-api-policy.mjs`. It reads `tests/fixtures/api/catalog.json` and the locally served `/stock.yaml`. Expect **GET /search min 5** and **original verified**. The catalog's declared remote server receives no operation.
3. Check **POST /items** followed by **GET /items/17**, a passed outcome and two audited attempts. The fixture independently checks the stored name sample, quantity 2 and colour green.
4. Expect **unverified**, the unsupported oneOf rule, and **GET blocked**. This scenario sends only the POST.
5. Inspect the arrival offsets for three controlled requests. Peak concurrency must be one and the third arrival should be about one second or more after the first. The probe server uses two requests per second and one active request.
6. A 302 is observed without following its external Location. The expected 302 assertion passes and the deliberately incorrect 200 assertion fails. This is an intentional negative check.
7. The fixture returns 429 with Retry-After of one second. Expect a delay of at least approximately one second before the next call. The private response header is displayed as **[redacted]**.
8. The final request is cancelled in flight. An unauthorised target is blocked with zero sends. Inspect the printed audit for scope, limits, count, status, suspension and timing. No supplied secret or raw input values should appear. Expect process exit zero and automatic fixture cleanup.
9. Optional focused reproduction after building uses `node --test tests/unit/api-*.test.mjs`. See [the policy](../api-execution-policy.md) and the [A–C walkthrough](api-import-and-requests.md).

Report the commit, Node version, numbered step, observed counters, safe status and error code for any discrepancy. Exclude raw workspace files, credentials and private documents.
