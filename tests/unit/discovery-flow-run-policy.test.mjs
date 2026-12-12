import { test } from "node:test";
import assert from "node:assert/strict";
import { restrictFlowPage } from "../../dist/discovery-flow-run-policy.js";

test("the restricted flow waits for its intercepted response to be released before browser cleanup", async () => {
  let intercept, init;
  const context = {
    on() {},
    async route(_pattern, handler) { intercept = handler; },
    async newCDPSession(target) {
      assert.equal(target, page);
      return { on() {}, async send() {} };
    },
  };
  const frame = { page: () => page, parentFrame: () => null };
  const page = { on() {}, mainFrame: () => frame, async addInitScript(script) { init = script; } };
  const url = "http://127.0.0.1:3201/prototype-controls";
  const policy = await restrictFlowPage(context, page, url, 1000);
  assert.equal(typeof init, "function");
  let release;
  const disposal = new Promise(resolve => { release = resolve; });
  let disposing;
  const disposalStarted = new Promise(resolve => { disposing = resolve; });
  const delivery = intercept({
    request: () => ({ isNavigationRequest: () => true, frame: () => frame, url: () => url, method: () => "GET" }),
    fetch: async () => ({ status: () => 200, async dispose() { disposing(); await disposal; } }),
    async fulfill() {},
  });
  await Promise.race([disposalStarted, delivery]);
  let settled = false;
  const cleanup = policy.settle().then(() => { settled = true; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(settled, false);
  release();
  await Promise.all([delivery, cleanup]);
  assert.equal(settled, true);
});
