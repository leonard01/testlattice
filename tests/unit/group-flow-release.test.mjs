import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFlowComposition } from "../../dist/flow-composition.js";
import { createWorkspaceTransfer } from "../../dist/workspace-transfer.js";

const page = "https://example.test/shop";
const other = "https://example.test/pay";
const step = (value) => ({ kind: "step", url: page, step: { id: randomUUID(), action: "find-text", value } });
const insert = (flowId) => ({ kind: "flow", id: randomUUID(), flowId, revision: 1 });
const hash = (value) => createHash("sha256").update(value).digest("hex");

async function fixture(t, pageFlows = []) {
  const root = await mkdtemp(join(tmpdir(), "flow-release-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const scope = { groupId: randomUUID(), suiteId: null };
  const foreign = { ...scope, groupId: randomUUID() };
  const groups = {
    list: async () => ({
      groups: [scope, foreign].map((s) => ({ id: s.groupId, pages: [{ url: page }, { url: other }] })),
    }),
  };
  const manual = { recall: async ({ url }) => ({ url, revision:3, elementRevision:0, elements: [], flows: url === page ? pageFlows : [] }) };
  const graph = createFlowComposition(root, groups, manual, {recallDraft:async () => ({revision:0,draft:null})}, async () => undefined);
  let expectedRevision = 0;
  const save = async (name, nodes, input = {}) => {
    const r = await graph.change({ ...scope, expectedRevision, name, nodes, mode: "save", ...input });
    expectedRevision = r.revision;
    return r.id;
  };
  return { root, graph, scope, foreign, save };
}

test("selected indirect consumers retain independent pins, later adopt all, and variants stay independent", async (t) => {
  const { graph, scope, foreign, save } = await fixture(t);
  const leaf = step("Before"),
    source = await save("Source", [leaf]);
  const parent = await save("Repeated", [insert(source), insert(source)]);
  const top = await save("Nested", [insert(parent)]);
  const sibling = await save("Sibling", [insert(source)]);
  const list = async () => new Map((await graph.list(scope)).flows.map((f) => [f.id, f]));
  assert.deepEqual(
    (await list()).get(source).affected.map((a) => [a.id, a.direct, a.count]),
    [
      [parent, true, 2],
      [top, false, 2],
      [sibling, true, 1],
    ],
  );
  const edited = { ...leaf, step: { ...leaf.step, value: "After" } };
  await save("Source", [edited], { id: source, mode: "selected", selected: [top] });
  const selected = await list();
  assert.equal(selected.get(parent).head, 1);
  assert.equal(selected.get(sibling).head, 1);
  const topRev = selected.get(top).versions.at(-1).nodes[0].revision;
  assert.deepEqual(
    selected.get(parent).versions[topRev - 1].nodes.map((n) => n.revision),
    [2, 2],
  );
  await save("Source", [leaf], { id: source, mode: "all" });
  const all = await list();
  for (const id of [parent, sibling])
    assert.ok(all.get(id).versions[all.get(id).head - 1].nodes.every((n) => n.revision === 3));
  const sourceHead = all.get(source).head;
  const variant = await save("Independent", [edited], { id: source, mode: "variant" });
  assert.notEqual(source, variant);
  assert.equal((await list()).get(source).head, sourceHead);
  await assert.rejects(save("independent", [edited], { id: source, mode: "variant" }), /unique/i);
  await assert.rejects(save("Foreign nested", [insert(top)], foreign), /selected suite pages/i);
  const unchanged = await graph.list(scope);
  await assert.rejects(save("Cycle", [insert(parent)], { id: source, mode: "all" }), /cyclic/i);
  await assert.rejects(
    save("Source", [leaf], { id: source, mode: "all", arrivalUrl: other }),
    /start or end page/i,
  );
  await assert.rejects(save("Stale", [leaf], { expectedRevision: 0 }), /reload/i);
  assert.deepEqual(await graph.list(scope), unchanged);
});

test("overridden insertion rejects adoption atomically and preserves the original historical target", async (t) => {
  const { graph, scope, save } = await fixture(t);
  const leaf = step("Original"),
    source = await save("Source", [leaf]);
  await save("Local value", [{ ...insert(source), overrides: [{ key: leaf.step.id, value: "My value" }] }]);
  const before = await graph.list(scope);
  await assert.rejects(save("Changed", [leaf], { id: source, mode: "all" }), /local edits/i);
  assert.deepEqual(await graph.list(scope), before);
});

test("offline transfer retains unresolved identifiers, rejects tampering and recovers interrupted writes", async (t) => {
  const { root, scope, save } = await fixture(t);
  const elementId = randomUUID(),
    node = { kind: "step", url: page, step: { id: randomUUID(), action: "click", elementId } };
  await save("Unresolved", [node]);
  const from = createWorkspaceTransfer(root, {});
  const bundle = await from.export({});
  const dest = await mkdtemp(join(tmpdir(), "flow-import-"));
  t.after(() => rm(dest, { force: true, recursive: true }));
  const to = createWorkspaceTransfer(dest, {});
  const [preview] = await to.preview(bundle);
  assert.equal(preview.state, "new");
  assert.ok(preview.unresolved[0].includes(elementId));
  assert.equal((await to.import(bundle)).added, 1);
  assert.equal((await to.import(bundle)).added, 0);
  const file = join(dest, "flow-compositions.json"),
    original = await readFile(file, "utf8");
  const graph = JSON.parse(original);
  assert.deepEqual(graph.flows[0].versions[0].nodes[0], node);
  assert.equal(graph.flows[0].groupId, scope.groupId);
  await assert.rejects(to.import({ ...bundle, checksum: "0".repeat(64) }), /checksum/i);
  const changed = structuredClone(bundle);
  changed.entries[0].data.flows[0].versions[0].name = "Collision";
  changed.checksum = hash(JSON.stringify(changed.entries));
  assert.equal((await to.preview(changed))[0].state, "conflict");
  await assert.rejects(to.import(changed), /conflict/i);
  assert.equal(await readFile(file, "utf8"), original);
  const temporary = JSON.stringify(changed.entries[0].data) + "\n";
  await writeFile(
    join(dest, ".asset-import-journal.json"),
    JSON.stringify([{ path: "flow-compositions.json", digest: hash(temporary), previous: graph }]),
  );
  await writeFile(file, temporary);
  await to.recover();
  assert.deepEqual(JSON.parse(await readFile(file, "utf8")), graph);
});

test("binding an edited legacy page flow checks its revision and writes the composition atomically", async t => {
  const original = step("Legacy outcome");
  const legacy = {id:randomUUID(),name:"Legacy",steps:[original.step]};
  const {scope, graph, save} = await fixture(t,[legacy]);
  const child = await save("Source",[step("Child outcome")]);
  const bind = { ...scope,url:page,id:legacy.id,expectedRevision:1,expectedPageRevision:3,expectedJourneyRevision:0,
    draft:{name:"Composed legacy",nodes:[original,insert(child)]} };
  await assert.rejects(graph.bind({...bind,expectedPageRevision:2}),/changed/i);
  await assert.rejects(graph.bind({...bind,expectedJourneyRevision:1}),/journey changed/i);
  await assert.rejects(graph.bind({...bind,draft:{...bind.draft,name:"Source"}}),/unique/i);
  assert.deepEqual(await graph.pageBindings(page),[]);
  const result = await graph.bind(bind);
  const list = await graph.list(scope);
  const version = list.flows.find(f=>f.id === result.id).versions[0];
  assert.deepEqual(version.nodes,bind.draft.nodes);
  assert.equal(list.revision,2);
  assert.equal((await graph.pageBindings(page))[0].sourceId,legacy.id);
  assert.deepEqual(legacy.steps,[original.step]);
  await assert.rejects(graph.bind({...bind,expectedRevision:2}),/reopen/i);
});

test("a page flow bound to another group remains a page choice without exposing that group's component #338", async t => {
  const legacy = { id: randomUUID(), name: "Ordinary from this page", steps: [step("Product ready").step] };
  const { scope, foreign, graph } = await fixture(t, [legacy]);
  const bound = await graph.bind({ ...foreign, url: page, id: legacy.id, expectedRevision: 0 });
  const available = await graph.list(scope);
  assert.deepEqual(available.flows, []);
  assert.deepEqual(available.catalogues[0].flows.map(f => f.id), [legacy.id]);
  assert.equal((await graph.pageBindings(page))[0].id, bound.id);
  const request = { ...scope, url: page, id: legacy.id, expectedRevision: 1,
    pageRevision: 3, elementRevision: 0, journeyRevision: 0 };
  await assert.rejects(graph.reuse({ ...request, url: page + "?q=other" }), /choose a page/i);
  await assert.rejects(graph.reuse({ ...request, pageRevision: 2 }), /changed/i);
  await assert.rejects(graph.reuse({ ...request, journeyRevision: 1 }), /journey changed/i);
  const reused = await graph.reuse(request);
  assert.notEqual(reused.id, bound.id);
  assert.deepEqual(await graph.reuse({ ...request, expectedRevision: reused.revision }), reused);
  assert.equal((await graph.list(scope)).flows[0].versions[0].nodes[0].step.value, "Product ready");
  assert.deepEqual((await graph.list(foreign)).flows.map(f => f.id), [bound.id]);
  assert.deepEqual((await graph.pageBindings(page)).map(binding => binding.id), [bound.id]);
});

test("page URL compositions retain exact catalogue addresses and stay outside group scopes", async t => {
  const original = { id: randomUUID(), name: "Page stock", steps: [step("Stock ready").step] };
  const { scope: group, graph, save } = await fixture(t, [original]);
  const exact = other + "?page=2";
  const scope = { groupId: null, suiteId: null, anchorUrl: page, catalogUrls: [page, exact] };
  const groupComponent = await save("Group stock", [step("Group")]);
  await assert.rejects(graph.list({ ...scope, catalogUrls: ["https://other.example.test/"] }), /same website/i);
  const reused = await graph.reuse({ ...scope, id: original.id, url: page, expectedRevision: 1,
    pageRevision: 3, elementRevision: 0, journeyRevision: 0 });
  const request = { ...scope, expectedRevision: reused.revision, mode: "save", name: "Page composition" };
  await assert.rejects(graph.change({ ...request, nodes: [insert(groupComponent)] }), /composition scope/i);
  await assert.rejects(graph.change({ ...request, nodes: [{ ...step("Wrong page"), url: other }] }), /outside/i);
  const parent = await graph.change({ ...request, nodes: [insert(reused.id), { ...step("Page two ready"), url: exact }] });
  const initial = await graph.list({ groupId: null, suiteId: null, anchorUrl: page });
  const multiPage = initial.flows.find(flow => flow.id === parent.id);
  assert.equal(multiPage.eligible, false);
  assert.deepEqual(multiPage.requiredPages, [exact]);
  assert.equal((await graph.list(scope)).flows.find(flow => flow.id === parent.id).eligible, true);
  assert.deepEqual((await graph.pageInventory(page)).pageCompositions.map(f => [f.id, f.catalogUrls]), [[parent.id, [page, exact]]]);
  assert.deepEqual((await graph.list(group)).flows.map(f => f.id), [groupComponent]);
});
