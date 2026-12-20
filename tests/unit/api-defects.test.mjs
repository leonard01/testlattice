import test from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {warehouse,preserve} from "../fixtures/api/warehouse.mjs";
import {stock,upload,expectation,status} from "../fixtures/api/fixture.mjs";
import {executeApproved} from "../../dist/api/execution.js";
import {openReport} from "../../dist/api/report.js";
import {openSuite} from "../../dist/api/suite.js";
import {importSpecification} from "../../dist/api/import.js";
import {saveConfiguration} from "../../dist/api/generation/config.js";
import {generateSaved} from "../../dist/api/generation/generator.js";

async function source(store,w,techniques,revision=1,seed=27) {
  const saved = await saveConfiguration(store,w.id,revision,{
    name:"Defect probes",seed,limit:500,techniques,variance:"high",combinations:"representative",
  });
  return generateSaved(store,w.id,saved.revision,w.specifications.at(-1).id,saved.config.id);
}

test("API G clean controls and five independently switched defects with frozen generated inputs",async t => {
  const f = await warehouse(t);
  const {workspace:w} = await importSpecification(f.store,await upload("generation.yaml"),{baseUrl:f.access.origin});
  const batch = await source(f.store,w,["happy","negative","boundary"]);
  const open = () => openSuite(f.store,w.id,batch.suite.id);
  const editor = await open();
  const find = (method,endpoint,technique,where=()=>true) => {
    const row = editor.view({method,endpoint,technique},{limit:200}).page
      .find(r => where(editor.inspect(r.id).requests[0]));
    assert.ok(row,method+" "+endpoint+" "+technique);
    return row.id;
  };
  const probes = {
    omission:find("POST","/inventory","negative",r => r.body && !Object.hasOwn(r.body,"quantity")),
    boundary:find("GET","/inventory","boundary",r => r.parameters.some(p => p.name==="limit" && p.value===100)),
    status:find("POST","/shipments","happy"),
    schema:find("POST","/reservations","happy"),
    value:find("GET","/reservations","happy"),
  };
  // All expectations are fixed before either the control or fault runs.
  await editor.expectations([{scope:{ids:[probes.omission]},status:400}]).apply();
  await (await open()).edit(probes.value,{checks:[{kind:"body",pointer:"/0/id",op:"eq",expected:1}]}).apply();
  const choice = (await open()).approval({ids:Object.values(probes)});
  assert.equal(choice.unresolved,0);
  const approval = await choice.approve();
  const run = () => executeApproved(f.store,f.access,approval.id,
    {target:f.access.origin,count:5,allowBulk:true,allowPost:true});
  const baseline = await run();
  assert.deepEqual(baseline.results.map(r => r.outcome),Array(5).fill("passed"));
  const detections = {};
  for (const [fault,id] of Object.entries(probes)) {
    f.faults.add(fault);
    const injected = await run();
    f.faults.clear();
    const report = await openReport(f.store,injected.id);
    const evidence = report.inspect(id);
    const result = evidence.result;
    assert.deepEqual(report.rerunSelection(),[id]);
    assert.equal(report.summary().totals.passed,4);
    const failed = result.steps[0].assertions.filter(a => !a.passed);
    const kinds = evidence.steps[0].assertions.filter(a => failed.some(b => b.assertionId === a.id)).map(a => a.kind);
    assert.ok(kinds.includes(({schema:"schema",value:"body"})[fault] ?? "status"));
    detections[fault] = {id,status:result.steps[0].statusCode,checks:kinds};
    await preserve("probe-"+fault,{clean:(await openReport(f.store,baseline.id)).inspect(id),injected:evidence});
  }
  console.log("Warehouse detections",JSON.stringify(detections));
  const original = await openReport(f.store,baseline.id);
  const frozen = original.exportResults();
  // Change an expectation, remove a member, regenerate and update the catalogue.
  await (await open()).edit(probes.omission,{checks:[{kind:"status",op:"eq",expected:422}]}).apply();
  await (await open()).remove({ids:[probes.value]}).apply();
  const current = await f.store.open(w.id);
  const next = await source(f.store,current.workspace,["happy"],current.revision,58);
  const modified = await f.store.open(w.id,next.revision);
  modified.workspace.specifications[0].catalogue.operations[0].selected = false;
  await f.store.save(modified.workspace,next.revision);
  const rerun = await run();
  assert.deepEqual(rerun.results.map(r => r.outcome),Array(5).fill("passed"));
  assert.equal((await openReport(f.store,baseline.id)).exportResults(),frozen);
  const list = await f.store.executionHistory(0,2);
  assert.equal(list.total,7);
  assert.equal(list.items.length,2);
  assert.ok(list.items.every(r => r.revision === approval.revision && !("results" in r)));
});

test("API G generated create plus explicit dependent read detects faulty persistence independently",async t => {
  const f = await stock(t,{profile:"controlled"});
  const batch = await source(f.store,f.w,["happy"]);
  const {workspace:w} = await f.store.open(f.w.id,batch.revision);
  const test = w.suites[0].tests.find(t => t.generated.operation.method === "POST");
  const post = w.requests.find(r => r.id === test.chain[0].requestId);
  test.chain[0].captures = [f.capture];
  w.requests.push(f.get);
  test.chain.push({id:randomUUID(),requestId:f.get.id,captures:[],assertions:[status(200),
    expectation({kind:"body",pointer:"/name",op:"eq",expected:post.body.name})]});
  const {revision} = await f.store.save(w,batch.revision);
  const approval = await f.store.approve(w.id,revision,batch.suite.id,[test.id]);
  const run = () => executeApproved(f.store,f.access,approval.id,f.permit(2,true));
  const clean = await run();
  assert.equal(clean.results[0].outcome,"passed");
  f.server.brokenReadback = true;
  const injected = await run();
  const report = await openReport(f.store,injected.id);
  const detail = report.inspect(test.id);
  assert.equal(detail.result.outcome,"assertion-failed");
  assert.deepEqual(detail.result.steps.map(s => s.statusCode),[201,200]);
  assert.ok(detail.result.steps[0].assertions.every(a => a.passed));
  assert.deepEqual(detail.result.steps[1].assertions.map(a => a.passed),[true,false]);
  assert.equal(report.summary().dimensions.operation["GET /items/{id}"].failed,1);
  assert.equal(report.summary().steps.passed,1);
  assert.equal(report.summary().totals.passed,0);
  assert.equal(report.groups().items[0].operation,"GET /items/{id}");
  await preserve("probe-dependent",{clean:(await openReport(f.store,clean.id)).inspect(test.id),injected:detail});
  console.log("Warehouse dependent",JSON.stringify({post:201,read:200,failed:"body",detected:true}));
});
