# API storage acceptance

Use Node 22 and a fresh checkout of `release/v0.5.0`. Use synthetic data only. This is a library checkpoint. There is no API dashboard or API target to start.

1. Run `npm ci --include=dev`, `npm run typecheck` and `npm run build`. Expect a clean build with `dist/api/contracts.js` and `dist/api/store.js`.
2. Run `node --test tests/unit/api-storage.test.mjs`. The tests use isolated temporary directories. The order fixture uses `https://example.invalid`, a synthetic GET and POST, seed 17, high variance and a 5,000 limit. It makes no requests.
3. Check the restart and history case. Revision 1 contains quantity 2 and seed 17. Revision 2 contains quantity 9 and seed 42. The recorded run must still display revision 1 values and statuses 201 then 200. A duplicate run ID must fail.
4. Check stale writes, regeneration and evidence. One concurrent writer succeeds. A duplicate manual case ID rejects the whole generated batch. Missing or reordered steps cannot pass. A failed POST can have an observation without a GET observation. Corrupt snapshots must remain untouched.
5. For browser compatibility, install Chromium with `npx playwright install chromium`, then run `npm run start:demo`. Open [TestLattice](http://127.0.0.1:3100/). Follow [Save an unfinished graph](visual-persistence.md#save-an-unfinished-graph) and [switch editors](editor-switch.md). Confirm previously saved UI content remains visible after reloading. Stop the demo with Ctrl+C.

Report commit, OS, filesystem, Node version, failing case and redacted output. Never send a real workspace or credentials.
