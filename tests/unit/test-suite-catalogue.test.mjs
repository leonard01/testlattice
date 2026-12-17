import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createReviewServer } from "../../dist/review-server.js";
import { findSavedFile } from "../../dist/site-storage.js";

const origin = "http://127.0.0.1:3201";
const start = origin + "/two-page/start";
const details = origin + "/two-page/details";
const template = JSON.parse(await readFile(new URL("../../examples/add-task.json", import.meta.url), "utf8"));

async function openReview(t, root) {
  const server = await createReviewServer(root);
  await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  const close = () => new Promise(resolve => server.close(resolve));
  t.after(() => { if (server.listening) return close(); });
  const address = "http://127.0.0.1:" + server.address().port;
  async function request(path, input, requestOrigin) {
    const response = await fetch(address + path, input === undefined ? undefined : {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(requestOrigin ? { Origin: requestOrigin } : {}) },
      body: JSON.stringify(input),
    });
    return { status: response.status, data: await response.json() };
  }
  return { request, close };
}

async function saveTest(request, title, sourceUrl) {
  const definition = { ...template, id: title.toLowerCase(), title };
  const response = await request("/api/save", { definition, baseURL: sourceUrl, testName: title });
  assert.equal(response.status, 200, JSON.stringify(response.data));
  return response.data.id;
}

test("named suites override default membership without changing approved URLs or bytes", async t => {
  const root = await mkdtemp(join(tmpdir(), "test-suite-catalogue-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const initialServer = await openReview(t, root);
  let request = initialServer.request;
  const path = "/api/test-suites";
  const first = await saveTest(request, "Start", start);
  const second = await saveTest(request, "Details", details);
  const foreign = await saveTest(request, "Other", "http://127.0.0.1:3202/");
  const legacy = "reviewed-1000000000000-00000000.json";
  await writeFile(join(root, legacy), JSON.stringify({ ...template, id: "legacy", title: "Legacy" }));
  const approvedFiles = await Promise.all([first, second, foreign, legacy].map(id => findSavedFile(root, id)));
  const original = await Promise.all(approvedFiles.map(file => readFile(file, "utf8")));

  async function change(input, status = 200) {
    const result = await request(path, input);
    assert.equal(result.status, status, JSON.stringify(result.data));
    return result.data;
  }
  const current = (await request(path)).data;
  const defaultId = "default:" + origin;
  assert.equal(current.revision, 0);
  assert.deepEqual(new Set(current.suites.find(suite => suite.id === defaultId).tests.map(item => item.id)),
    new Set([first, second]));
  assert.equal(current.suites.find(suite => suite.origin === null).tests[0].id, legacy);

  const created = await change({ action: "create", expectedRevision: 0, name: start, origin });
  const suite = created.suites.find(suite => suite.name === start);
  assert.equal(suite.kind, "named");
  assert.deepEqual(suite.tests, []);
  assert.notEqual(suite.id, start);
  await change({ action: "create", expectedRevision: 1, name: start.toUpperCase(), origin }, 409);
  // Mixed origins are supported for named suites with a known approved source URL.
  await change({ action: "assign", expectedRevision: 1, testId: legacy, suiteId: suite.id }, 400);

  const movedOne = await change({ action: "assign", expectedRevision: 1, testId: second, suiteId: suite.id });
  assert.deepEqual(movedOne.suites.find(item => item.id === defaultId).tests.map(item => item.id), [first]);
  assert.deepEqual(movedOne.suites.find(item => item.id === suite.id).tests.map(item => item.sourceUrl), [details]);
  const movedBoth = await change({ action: "assign", expectedRevision: 2, testId: first, suiteId: suite.id });
  assert.equal(movedBoth.suites.some(item => item.id === defaultId), false);
  assert.deepEqual(new Set(movedBoth.suites.find(item => item.id === suite.id).tests.map(item => item.sourceUrl)),
    new Set([start, details]));

  await initialServer.close();
  request = (await openReview(t, root)).request;
  assert.deepEqual((await request(path)).data, movedBoth);
  const renamed = await change({ action: "rename", expectedRevision: 3, suiteId: suite.id, name: "Journey smoke" });
  assert.equal(renamed.suites.find(item => item.id === suite.id).name, "Journey smoke");
  await change({ action: "rename", expectedRevision: 3, suiteId: suite.id, name: "Stale edit" }, 409);
  const another = await change({ action: "create", expectedRevision: 4, name: "Journeys to revisit", origin });
  const secondSuite = another.suites.find(item => item.name === "Journeys to revisit");
  const reassigned = await change({ action: "assign", expectedRevision: 5, testId: second, suiteId: secondSuite.id });
  assert.deepEqual(reassigned.suites.find(item => item.id === suite.id).tests.map(item => item.id), [first]);
  assert.deepEqual(reassigned.suites.find(item => item.id === secondSuite.id).tests.map(item => item.id), [second]);
  await change({ action: "assign", expectedRevision: 6, testId: second, suiteId: null });
  await change({ action: "delete", expectedRevision: 7, suiteId: suite.id, confirmed: false }, 400);
  const deleted = await change({ action: "delete", expectedRevision: 7, suiteId: suite.id, confirmed: true });
  assert.equal(deleted.suites.some(item => item.id === suite.id), false);
  assert.deepEqual(new Set(deleted.suites.find(item => item.id === defaultId).tests.map(item => item.id)),
    new Set([first, second]));
  assert.deepEqual(deleted.suites.find(item => item.id === secondSuite.id).tests, []);
  const mixed = await change({action:"assign", expectedRevision:8, testId:foreign, suiteId:secondSuite.id});
  assert.deepEqual(mixed.suites.find(item => item.id === secondSuite.id).tests.map(item => item.id), [foreign]);
  assert.deepEqual(await Promise.all(approvedFiles.map(file => readFile(file, "utf8"))), original);
});

test("suite mutations reject foreign requests, racing writes and corrupted persisted membership", async t => {
  const root = await mkdtemp(join(tmpdir(), "test-suite-integrity-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { request } = await openReview(t, root);
  const path = "/api/test-suites";
  const create = { action: "create", expectedRevision: 0, name: "First", origin };
  assert.equal((await request(path, create, "http://example.test")).status, 403);
  const results = await Promise.all([request(path, create), request(path, { ...create, name: "Concurrent" })]);
  assert.deepEqual(results.map(result => result.status).sort(), [200, 409]);
  const stored = join(root, "test-suites.json");
  const data = JSON.parse(await readFile(stored, "utf8"));
  const broken = JSON.stringify({ ...data, suites: [data.suites[0], data.suites[0]] });
  await writeFile(stored, broken);
  assert.equal((await request(path)).status, 500);
  assert.equal((await request(path, { ...create, expectedRevision: 1 })).status, 500);
  assert.equal(await readFile(stored, "utf8"), broken);
});
