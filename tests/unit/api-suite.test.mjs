import test from "node:test";
import assert from "node:assert/strict";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {cpus} from "node:os";
import {fixture,upload} from "../fixtures/api/fixture.mjs";
import {capacityFile} from "../fixtures/api/generation-capacity.mjs";
import {openSuite} from "../../dist/api/suite.js";
import {importSpecification} from "../../dist/api/import.js";
import {saveConfiguration} from "../../dist/api/generation/config.js";
import {generateSaved,generate} from "../../dist/api/generation/generator.js";

async function sample(t,file,options={}) {
  const f = await fixture(t);
  const {workspace:w} = await importSpecification(f.store,file);
  const {config,revision} = await saveConfiguration(f.store,w.id,1,{
    name:"Sample",seed:27,limit:90,techniques:"complete",variance:"high",combinations:"pairwise",...options,
  });
  const batch = await generateSaved(f.store,w.id,revision,w.specifications[0].id,config.id);
  const open = () => openSuite(f.store,w.id,batch.suite.id);
  return {...f,w,batch,config,open};
}

test("API F warehouse preparation, explicit choices, conflicts, cancel, undo and immutable decisions",async () => {
  const {stdout} = await promisify(execFile)(process.execPath,["scripts/demo-api-suite.mjs"]);
  console.log(stdout.trim());
});

test("API F exact selection across pages, protected documentation, stale previews and pinned history",async t => {
  const {open,batch,store,w,config} = await sample(t,await upload("generation.yaml"));
  const editor = await open();
  const again = generate(w.specifications[0],config);
  assert.deepEqual(again.suite,batch.suite);
  assert.deepEqual(again.report.coverage,batch.report.coverage);
  const all = editor.view({}, {limit:100});
  const pending = editor.view({state:"unresolved"},{limit:100}).page;
  assert.ok(pending.length > 1);
  const [x,y] = pending;
  const {technique,field} = x.tags[0];
  const scope = {technique,field,endpoint:x.endpoint,method:x.method,search:x.endpoint};
  assert.ok(editor.view(scope).page.some(r => r.id === x.id));
  assert.equal(editor.view(scope,{collapsed:[x.method+" "+x.endpoint]}).visible,0);
  assert.equal(editor.view({},{limit:1,offset:1}).page[0].id,all.page[1].id);
  assert.throws(() => editor.view({},{limit:201}));
  await assert.rejects(editor.approval({state:"unresolved"}).approve(),/resolved/);
  const documented = all.page.find(r => r.source === "documented");
  assert.throws(() => editor.edit(documented.id,{checks:[{kind:"status",op:"eq",expected:400}]}),/documented/);
  const stale = editor.remove({});
  const rule = {scope:{ids:[x.id,y.id,documented.id],exclude:[y.id]},status:422};
  const plan = editor.expectations([rule,rule]);
  assert.deepEqual(plan.ids,[x.id]);
  assert.deepEqual(plan.protectedIds,[documented.id]);
  assert.deepEqual(plan, {...plan,ids:editor.expectations([rule]).ids});
  const applied = await plan.apply();
  await assert.rejects(stale.apply(),/Stale/);
  const edited = await open();
  assert.deepEqual(edited.expectations([{scope:{ids:[x.id]},status:400}]).conflicts,[x.id]);
  const pinned = await edited.approval({ids:[x.id,y.id]}).approve();
  assert.deepEqual(pinned.testIds,[x.id]);
  await assert.rejects(applied.undo(),/approved/);
  const approved = await open();
  assert.equal(approved.view({state:"approved"}).total,1);
  const old = approved.inspect(x.id);
  const request = {...old.requests[0],timeoutMs:2500};
  await approved.edit(x.id,{request}).apply();
  const changed = await open();
  assert.equal(changed.inspect(x.id).requests[0].timeoutMs,2500);
  assert.equal(changed.approval({ids:[x.id]}).unresolved,1);
  await changed.remove({ids:[x.id]}).apply();
  assert.equal((await open()).view().total,all.total-1);
  assert.deepEqual((await store.approved(pinned.id)).tests[0],old.test);
});

test("API F pairwise accounting separates incomplete, complete and non-pairwise modes",async t => {
  const {batch,w,config} = await sample(t,capacityFile(),{limit:6,techniques:["happy","happy-variance"]});
  const c = batch.report.coverage;
  assert.equal(c.operations.covered,1);
  assert.equal(c.truncated,true);
  assert.equal(c.pairwise.total,375);
  assert.equal(c.pairwise.state,"incomplete");
  assert.ok(c.pairwise.covered < 375 && c.pairwise.missing.length);
  const complete = generate(w.specifications[0],{...config,limit:1000});
  assert.equal(complete.report.coverage.pairwise.state,"complete");
  assert.equal(complete.report.coverage.pairwise.covered,375);
});

test("API F cold open and scoped read measurements across catalogues",async t => {
  for (const [name,file,options] of [
    ["stock",await upload("stock.yaml"),{combinations:"representative"}],
    ["warehouse",await upload("generation.yaml"),{limit:1000}],
    ["capacity",capacityFile(),{limit:5000,techniques:["happy-variance"],combinations:"exhaustive"}],
  ]) {
    const {batch,open} = await sample(t,file,options);
    const start = performance.now();
    const editor = await open();
    const loaded = performance.now();
    const filtered = editor.view({method:"POST",search:"post"},{limit:50});
    const filterMs = performance.now()-loaded;
    assert.ok(filtered.total && filtered.page.length <= 50);
    if (name === "capacity") {
      assert.equal(filtered.total,5000);
      assert.equal(batch.report.coverage.pairwise.state,"not-requested");
    }
    console.log("Suite timings",JSON.stringify({name,rows:batch.suite.tests.length,generatePersistMs:batch.elapsedMs,
      openMs:Math.round(loaded-start),filterMs:+filterMs.toFixed(2),cores:cpus().length}));
  }
});
