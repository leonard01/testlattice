import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createReviewServer } from "../../dist/review-server.js";

test("suite page reads preserve exact identities, separate observations and unreconciled v1 records", async t => {
  const root = await mkdtemp(join(tmpdir(), "suite-pages-"));
  let server, base;
  async function open() {
    server = await createReviewServer(root);
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    base = "http://127.0.0.1:" + server.address().port + "/api/test-suites/pages";
  }
  async function close() {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
  t.after(async () => {
    if (server?.listening) await close();
    await rm(root, {recursive:true, force:true});
  });
  const suiteFile = join(root, "test-suites.json"), groupFile = join(root, "discovery-url-groups.json");
  const origin = "https://books.example.test", paper = origin + "/books?edition=paper", digital = origin + "/books?edition=digital";
  const [books, empty, other, missing] = Array.from({length:4}, () => randomUUID());
  const observation = status => ({key:randomUUID(), status, observedAt:"2026-12-15T10:00:00.000Z",
    requestedPageMatched:true, elements:[], limitations:[], savedCount:0});
  const groups = [
    {id:randomUUID(),name:"Print",pages:[{url:paper,label:"Books",observation:observation("observed")}]},
    {id:randomUUID(),name:"Editions",initialSuiteId:books,pages:[{url:paper,label:"Paper",startingPage:false,observation:observation("partial")},{url:digital}]},
    {id:randomUUID(),name:"Another library",pages:[{url:paper,label:"Other"}]},
  ];
  const catalogue = {schemaVersion:1,revision:9,suites:[{id:books,name:"Books",origin},{id:empty,name:"Empty",origin},
    {id:other,name:"Other",origin}],memberships:[],groupAssignments:[
    {groupId:groups[0].id,suiteId:books},{groupId:groups[1].id,suiteId:books},{groupId:groups[2].id,suiteId:other}]};
  await writeFile(suiteFile, JSON.stringify(catalogue));
  await writeFile(groupFile, JSON.stringify({schemaVersion:1,revision:17,groups}));
  const read = async id => {
    const response = await fetch(base + (id ? "?suiteId=" + id : ""));
    assert.equal(response.status, 200);
    return response.json();
  };
  async function verifyFromDisk() {
    const stored = JSON.parse(await readFile(groupFile, "utf8"));
    const suites = JSON.parse(await readFile(suiteFile, "utf8"));
    const links = suites.groupAssignments.filter(link => link.suiteId === books);
    const records = stored.groups.filter(group => links.some(link => link.groupId === group.id))
      .flatMap(group => group.pages.map(page => [page.url, group.id, page.label, page.observation?.key]));
    const result = await read(books);
    assert.deepEqual([result.suiteRevision, result.groupRevision], [suites.revision, stored.revision]);
    assert.deepEqual(result.pages.map(page => page.url), [...new Set(records.map(([url]) => url))]);
    assert.deepEqual(result.pages.flatMap(page => page.sources.map(source =>
      [page.url, source.groupId, source.label, source.observation?.key])), records);
    assert.deepEqual(result.pages[0].sources.map(source => [source.startingPage,source.observation.status]),
      [[true,"observed"],[false,"partial"]]);
    assert.deepEqual((await read(empty)).pages, []);
    assert.equal((await read(other)).pages[0].sources.length, 1);
    assert.equal((await read()).pages[0].sources.length, 3);
  }
  await open();
  await verifyFromDisk();
  await close();
  await open();
  await verifyFromDisk();

  // Simulate a pre-assignment catalogue after startup, independently of startup reconciliation.
  delete catalogue.groupAssignments;
  const legacy = JSON.stringify(catalogue);
  await writeFile(suiteFile, legacy);
  const groupBytes = await readFile(groupFile);
  assert.deepEqual((await read(books)).pages.map(page => page.sources[0].groupId), [groups[1].id,groups[1].id]);
  assert.equal((await read()).pages[0].sources[0].suiteId, null);
  assert.equal(await readFile(suiteFile,"utf8"), legacy);
  catalogue.groupAssignments = [{groupId:missing,suiteId:books}];
  const stale = JSON.stringify(catalogue);
  await writeFile(suiteFile, stale);
  assert.deepEqual((await read(books)).missingGroupIds, [missing]);
  assert.equal((await fetch(base + "?suiteId=" + missing)).status, 404);
  assert.equal((await fetch(base + "?suiteId=")).status, 400);
  assert.equal((await fetch(base, {headers:{Origin:"https://unrelated.example"}})).status, 403);
  assert.equal(await readFile(suiteFile,"utf8"), stale);
  assert.deepEqual(await readFile(groupFile), groupBytes);
});
