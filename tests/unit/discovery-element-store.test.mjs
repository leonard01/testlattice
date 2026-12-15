import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canonicalDiscoveryPageURL, createDiscoveryElementStore } from "../../dist/discovery-element-store.js";

const url = "http://example.test/page";
const observedAt = "2026-11-30T12:00:00.000Z";
const element = index => ({ id: randomUUID(), name: `button${index}`, type: "button", visible: true, disabled: false,
  readOnly: false, actions: ["Click"], locator: { strategy: "css", matches: 1, selector: `html > body:nth-of-type(1) > button:nth-of-type(${index})` } });
const report = (...elements) => ({ status: "observed", requestedPageMatched: true, observedAt, elements });
const choice = (element, name = element.name) => ({ id: element.id, name });
const request = (scan, expectedRevision, selected, confirmNew = false) => ({ ...scan, expectedRevision, selected, confirmNew });

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "discovery-element-store-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return { root, store: createDiscoveryElementStore(root) };
}

test("canonical URL keeps distinct paths and rejects ambiguous or sensitive scopes", () => {
  assert.equal(canonicalDiscoveryPageURL(" HTTP://EXAMPLE.TEST:80/other/../page "), url);
  assert.equal(canonicalDiscoveryPageURL("https://example.test:443"), "https://example.test/");
  assert.equal(canonicalDiscoveryPageURL(url + "/"), url + "/");
  assert.equal(canonicalDiscoveryPageURL(url + "?a=1"), url + "?a=1");
  for (const address of [url + "?", url + "?token=1", url + "#", url + "#part", "http://user@example.test", "http://@example.test", "http:example.test", "file:///example", "http://example.test\\other"]) {
    assert.equal(canonicalDiscoveryPageURL(address), undefined, address);
  }
});

test("only selected live observations are saved, and rediscovery requires explicit review", async t => {
  const { root, store } = await fixture(t);
  const first = element(1), second = element(2);
  const scan = store.registerScan(url, report(first, second));
  assert.deepEqual(await readdir(root), []);
  assert.equal((await store.recall({ url })).revision, 0);
  await assert.rejects(store.save(request(scan, 0, [choice(element(3))])), { status: 400 });
  await assert.rejects(store.save(request(scan, 0, [choice(first), choice(first)])), { status: 400 });
  await assert.rejects(store.save({ ...request(scan, 0, [choice(first)]), url: url + "/other" }), { status: 409 });
  await assert.rejects(store.save({ ...request(scan, 0, [choice(first)]), selected: [{ ...choice(first), locator: second.locator }] }), { status: 400 });
  const saved = await store.save(request(scan, 0, [choice(first, "First button")]));
  assert.deepEqual(saved.elements, [{ ...first, name: "First button", observedAt }]);
  await assert.rejects(store.save(request(scan, 1, [choice(first)], true)), { status: 400 });
  await assert.rejects(store.save(request(scan, 0, [choice(second)], true)), { status: 409 });
  await assert.rejects(store.save(request(scan, 1, [choice(second)])), { status: 409 });
  const continued = await store.save(request(scan, saved.revision, [choice(second)], true));
  assert.deepEqual(continued.elements, [...saved.elements, { ...second, observedAt }]);
  await assert.rejects(store.save(request(scan, continued.revision, [choice(second)], true)), { status: 409 });
  assert.deepEqual(await createDiscoveryElementStore(root).recall({ url }), continued);
  assert.deepEqual((await store.recall({ url: url + "/other" })).elements, []);

  const overlap = element(1), addition = element(3);
  const rediscovery = store.registerScan(url, report(overlap, addition));
  await assert.rejects(store.save(request(rediscovery, continued.revision, [choice(overlap), choice(addition)], true)), { status: 409 });
  await assert.rejects(store.save(request(rediscovery, continued.revision, [choice(addition)])), { status: 409 });
  assert.deepEqual(await store.recall({ url }), continued);
  assert.equal(store.registerScan(url + "#fragment", report(addition)).scanId, undefined);
  assert.equal(store.registerScan(url, { ...report(addition), requestedPageMatched: false }).scanId, undefined);
  assert.equal(store.registerScan(url, { ...report(addition), status: "unavailable" }).scanId, undefined);
  const appended = await store.save(request(rediscovery, continued.revision, [choice(addition)], true));
  assert.deepEqual(appended.elements, [...continued.elements, { ...addition, observedAt }]);
});

test("failed atomic replacement and invalid saved data leave the original file in place", async t => {
  const { root, store } = await fixture(t);
  const first = element(1);
  const saved = await store.save(request(store.registerScan(url, report(first)), 0, [choice(first)]));
  const folder = join(root, "discovery-elements");
  const [filename] = await readdir(folder);
  const file = join(folder, filename);
  const bytes = await readFile(file, "utf8");
  const next = element(2);
  const payload = request(store.registerScan(url, report(next)), 1, [choice(next)], true);
  const nodeFs = createRequire(import.meta.url)("node:fs/promises");
  const mockedRename = t.mock.method(nodeFs, "rename", async () => { throw Error("Synthetic rename failure"); });
  syncBuiltinESMExports();
  try {
    await assert.rejects(store.save(payload), { status: 500 });
    assert.equal(mockedRename.mock.callCount(), 1);
    assert.equal(await readFile(file, "utf8"), bytes);
    assert.deepEqual(await readdir(folder), [filename]);
  } finally {
    mockedRename.mock.restore();
    syncBuiltinESMExports();
  }

  for (const invalid of ["{invalid", JSON.stringify({ ...saved, url: url + "/other" }), JSON.stringify({ ...saved, schemaVersion: 2 })]) {
    await writeFile(file, invalid);
    await assert.rejects(store.recall({ url }), { status: 500 });
    await assert.rejects(store.save(payload), { status: 500 });
    assert.equal(await readFile(file, "utf8"), invalid);
  }
  await writeFile(file, bytes);
  assert.equal((await store.save(payload)).revision, 2);
});

test("competing writes and stale revisions cannot drop another selection", async t => {
  const { root, store } = await fixture(t);
  const other = createDiscoveryElementStore(root);
  const first = element(1), second = element(2);
  const firstInput = request(store.registerScan(url, report(first)), 0, [choice(first)]);
  const otherInput = request(other.registerScan(url, report(second)), 0, [choice(second)]);
  const writes = await Promise.allSettled([store.save(firstInput), other.save(otherInput)]);
  const winner = writes.find(result => result.status === "fulfilled");
  assert.equal(writes.filter(result => result.status === "fulfilled").length, 1);
  assert.equal(writes.find(result => result.status === "rejected").reason.status, 409);
  const losingStore = writes[0].status === "rejected" ? store : other;
  const losingInput = writes[0].status === "rejected" ? firstInput : otherInput;
  await assert.rejects(losingStore.save(losingInput), { status: 409 });
  assert.deepEqual(await store.recall({ url }), winner.value);
});

test("rename and confirmed removal preserve identity, reject stale writes, and require a fresh scan to re-add", async t => {
  const { root, store } = await fixture(t);
  const first = element(1), second = element(2);
  const initial = await store.save(request(store.registerScan(url, report(first, second)), 0, [choice(first), choice(second)]));
  const renamed = await store.rename({ url, id: first.id, name: " New label ", expectedRevision: initial.revision });
  assert.deepEqual(renamed.elements, [{ ...initial.elements[0], name: "New label" }, initial.elements[1]]);
  await assert.rejects(store.rename({ url, id: first.id, name: "Stale", expectedRevision: initial.revision }), { status: 409 });
  await assert.rejects(store.rename({ url, id: first.id, name: "  ", expectedRevision: renamed.revision }), { status: 400 });
  await assert.rejects(store.remove({ url, id: first.id, confirmed: false, expectedRevision: renamed.revision }), { status: 400 });
  assert.deepEqual(await store.recall({ url }), renamed);
  const replacement = element(1);
  const previousScan = store.registerScan(url, report(replacement));
  const removed = await store.remove({ url, id: first.id, confirmed: true, expectedRevision: renamed.revision });
  assert.deepEqual(removed.elements, [initial.elements[1]]);
  await assert.rejects(store.save(request(previousScan, removed.revision, [choice(replacement)], true)), { status: 409 });
  const empty = await store.remove({ url, id: second.id, confirmed: true, expectedRevision: removed.revision });
  assert.deepEqual(empty.elements, []);
  assert.deepEqual(await createDiscoveryElementStore(root).recall({ url }), empty);
  await assert.rejects(store.save(request(store.registerScan(url, report(replacement)), 0, [choice(replacement)])), { status: 409 });
  const discovered = await store.save(request(store.registerScan(url, report(replacement)), empty.revision, [choice(replacement)]));
  assert.equal(discovered.elements[0].id, replacement.id);
});

test("legacy Click evidence refresh requires the same link and retains its saved identity", async t => {
  const {store} = await fixture(t);
  const original = {...element(1), type:"link", identityFingerprint:"a".repeat(64)};
  const first = store.registerScan(url,report(original));
  await store.save(request(first,0,[choice(original)]));
  const observed = {...original,id:randomUUID(),flowClickEligibility:"fragment",actions:[]};
  const saveReview = candidate => {
    const scan = store.registerScan(url,report(candidate));
    return store.reviewClick({...scan,id:original.id,observedId:candidate.id,expectedRevision:1,confirmed:true});
  };
  await assert.rejects(saveReview({...observed,identityFingerprint:"b".repeat(64)}),{status:409});
  const changed = await saveReview(observed);
  assert.equal(changed.revision,2);
  assert.equal(changed.elements[0].id,original.id);
  assert.equal(changed.elements[0].identityFingerprint,original.identityFingerprint);
  assert.equal(changed.elements[0].flowClickEligibility,"fragment");
  assert.deepEqual(changed.elements[0].actions,[]);
});

test("reviewing an existing fragment link keeps its saved ID and pins its new Click evidence", async t => {
  const {store} = await fixture(t);
  const original = {...element(1), type:"link", identityFingerprint:"a".repeat(64), flowClickEligibility:"fragment", actions:[]};
  await store.save(request(store.registerScan(url,report(original)),0,[choice(original)]));
  const observed = {...original,id:randomUUID(),flowClickEligibility:"supported",
    sameDocumentLinkFingerprint:"b".repeat(64),actions:["Click"]};
  const scan = store.registerScan(url,report(observed));
  const changed = await store.reviewClick({...scan,id:original.id,observedId:observed.id,expectedRevision:1,confirmed:true});
  assert.equal(changed.elements[0].id,original.id);
  assert.equal(changed.elements[0].identityFingerprint,original.identityFingerprint);
  assert.equal(changed.elements[0].sameDocumentLinkFingerprint,observed.sameDocumentLinkFingerprint);
  assert.deepEqual((await store.recall({url})).elements[0].actions,["Click"]);
});
