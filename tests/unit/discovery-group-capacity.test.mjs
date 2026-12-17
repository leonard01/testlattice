import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDiscoveryUrlGroups } from "../../dist/discovery-url-groups.js";
import { createWorkspaceTransfer } from "../../dist/workspace-transfer.js";

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "discovery-group-capacity-"));
  t.after(() => rm(root, {recursive:true, force:true}));
  const store = createDiscoveryUrlGroups(root, () => assert.fail("Unexpected scan"), {});
  return {root, store, file:join(root, "discovery-url-groups.json")};
}

test("page groups beyond twelve persist and transfer without losing group or page identities", async t => {
  const source = await fixture(t), target = await fixture(t);
  const groups = Array.from({length:12}, (_, i) => ({
    id:randomUUID(), name:"Library " + i, pages:[{url:"https://library.example.test/books?edition=" + i}],
  }));
  await writeFile(source.file, JSON.stringify({schemaVersion:1, revision:12, groups}));
  const next = {expectedRevision:12, name:"Additional library", pages:[{url:"https://library.example.test/new"}]};
  await source.store.save(next);
  await assert.rejects(source.store.save(next), {status:409});
  const stored = JSON.parse(await readFile(source.file, "utf8"));
  assert.equal(stored.groups.length, 13);
  assert.deepEqual(stored.groups.slice(0,12), groups);
  const from = createWorkspaceTransfer(source.root, {}), to = createWorkspaceTransfer(target.root, {});
  const bundle = await from.export({});
  await writeFile(target.file, JSON.stringify({schemaVersion:1,revision:12,groups}));
  await to.import(bundle);
  assert.deepEqual(await target.store.readCatalogue(), stored);
  assert.deepEqual((await to.export({})).entries, bundle.entries);
});

test("group storage still rejects bad records, duplicate identities, unsafe URLs and oversized catalogues", async t => {
  const {root, store, file} = await fixture(t);
  const entry = {id:randomUUID(), name:"Books", pages:[{url:"https://library.example.test/books"}]};
  const doc = groups => ({schemaVersion:1, revision:1, groups});
  for (const groups of [[entry,entry], [{...entry,pages:[]}], [{...entry,pages:[...entry.pages,...entry.pages]}]]) {
    const bytes = JSON.stringify(doc(groups));
    await writeFile(file, bytes);
    await assert.rejects(store.readCatalogue(), {status:500});
    assert.equal(await readFile(file,"utf8"), bytes);
  }
  await writeFile(file, JSON.stringify(doc([entry])));
  for (const url of ["file:///tmp/books","https://user:secret@library.example.test/","https://library.example.test/?token=sample"]) {
    await assert.rejects(store.save({expectedRevision:1,name:"Blocked",pages:[{url}]}), {status:400});
  }
  const limit = 8 * 1024 * 1024;
  const pages = Array.from({length:4300}, (_, i) => ({url:"https://library.example.test/" + "a".repeat(1900) + i}));
  const bytes = JSON.stringify(doc([{...entry,pages}]));
  assert.ok(Buffer.byteLength(bytes) < limit);
  // A second group must cross the actual compact-JSON budget, even before its metadata is counted.
  const extraPages = pages.slice(0,60);
  assert.ok(Buffer.byteLength(bytes) + Buffer.byteLength(JSON.stringify(extraPages)) > limit);
  await writeFile(file, bytes);
  await assert.rejects(store.save({expectedRevision:1,name:"Extra pages",pages:extraPages}), /8 MiB storage limit/);
  assert.equal(await readFile(file,"utf8"), bytes);
  await writeFile(file, bytes.padEnd(limit + 1));
  await assert.rejects(store.readCatalogue(), /8 MiB storage limit/);
  await assert.rejects(createWorkspaceTransfer(root, {}).export({}), /8 MiB storage limit/);
  assert.equal((await readFile(file)).length, limit + 1);
});
