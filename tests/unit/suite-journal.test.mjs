import test from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {mkdtemp, writeFile, readFile, rm, readdir} from "node:fs/promises";
import {suiteJournal, digest} from "../../dist/suite-journal.js";
import {validateCatalogue} from "../../dist/test-suite-store.js";
import {urlGroupCatalogueSchema} from "../../dist/discovery-url-groups.js";

const id = randomUUID(), origin = "https://first.example", url = origin + "/?edition=a";
const original = {schemaVersion:1,revision:1,groups:[{id,name:"Books",pages:[{url}]}]};
const mixed = {schemaVersion:2,revision:2,groups:[{...original.groups[0],pages:[{url},{url:"https://second.example/"}]}]};
const legacy = {schemaVersion:1,revision:1,suites:[{id, name:"Books", origin}],memberships:[],groupAssignments:[{groupId:id,suiteId:id}]};
const designated = {...legacy,schemaVersion:2,revision:2,groupAssignments:[{groupId:id,suiteId:id,designated:true}]};

test("legacy schemas reject mixed pages and lifecycle flags until explicitly upgraded", () => {
  assert.throws(()=>validateCatalogue({...designated,schemaVersion:1}));
  assert.throws(()=>urlGroupCatalogueSchema.parse({...mixed,schemaVersion:1}));
  assert.throws(()=>validateCatalogue({...designated,suites:[{...legacy.suites[0],retired:true}],
    memberships:[{testId:randomUUID(),suiteId:id}]}));
});

for (const boundary of ["journal", "groups", "suites", "observation race", "dual journals"]) {
  test("paired attachment recovery after " + boundary, async t => {
    const root = await mkdtemp(join(tmpdir(),"suite-transaction-"));
    t.after(()=>rm(root,{recursive:true,force:true}));
    const file = name => join(root,name);
    const prepare = (before,after) => ({before:digest(JSON.stringify(before)),
      text:JSON.stringify(after),after:digest(JSON.stringify(after))});
    const groups = prepare(original,mixed), suites = prepare(legacy,designated);
    const g = file("discovery-url-groups.json"), s = file("test-suites.json");
    await writeFile(g,["groups","suites"].includes(boundary) ? groups.text : JSON.stringify(original));
    await writeFile(s,boundary === "suites" ? suites.text : JSON.stringify(legacy));
    await writeFile(file(".suite-update.json"),JSON.stringify({version:1,groups,suites}));
    const log = suiteJournal(root);
    if (boundary === "observation race" || boundary === "dual journals") {
      if (boundary === "dual journals") await writeFile(file(".asset-import-journal.json"),"{}");
      else {
        const observation = {key:randomUUID(),status:"observed",requestedPageMatched:true,observedAt:new Date().toISOString(),
          limitations:[],elements:[],savedCount:0};
        await writeFile(g,JSON.stringify(urlGroupCatalogueSchema.parse({...original,groups:[
          {...original.groups[0],pages:[{url,observation}]}]})));
      }
      const files = async () => Promise.all((await readdir(root)).sort().map(name=>readFile(file(name),"utf8")));
      const before = await files();
      await assert.rejects(log.recover(), /snapshot/);
      assert.deepEqual(await files(),before);
      return;
    }
    await log.recover();
    await log.recover();
    assert.equal(digest(await readFile(g,"utf8")),groups.after);
    assert.equal(digest(await readFile(s,"utf8")),suites.after);
    assert.deepEqual((await readdir(root)).sort(),["discovery-url-groups.json","test-suites.json"]);
  });
}
