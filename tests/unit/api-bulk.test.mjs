import test from "node:test";
import assert from "node:assert/strict";
import {randomUUID as id} from "node:crypto";
import {readdir,writeFile} from "node:fs/promises";
import {join} from "node:path";
import {stock,upload} from "../fixtures/api/fixture.mjs";
import {lab} from "../fixtures/api/safety.mjs";
import {createApiStore} from "../../dist/api/store.js";
import {createTest} from "../../dist/api/requests.js";
import {executeApproved} from "../../dist/api/execution.js";
import {openSuite} from "../../dist/api/suite.js";
import {stableId} from "../../dist/api/generation/config.js";

const settings = {profile:"controlled",concurrency:3,rps:50};
async function chains(t,change=()=>{}) {
  // Keep the request linked to the exact specification used for the response check.
  const document = await upload("stock.yaml");
  document.bytes = Buffer.from(document.bytes.toString().replace("        colour:",
    "        reference: {type: string, format: uuid}\n        colour:"));
  const f = await stock(t,settings,document);
  f.post.body.reference = "{{run-test-id}}";
  const tests = ["Red","Blue","Green"].map(name => ({
    ...createTest(name,f.steps),reviewRequired:false,isolation:{uniqueBodyField:"reference"},
  }));
  const suite = {id:id(),name:"Isolated",tests};
  f.w.requests = [f.post,f.get];
  f.w.suites = [suite];
  change(f,tests);
  await f.store.save(f.w,1);
  const editor = await openSuite(f.store,f.w.id,suite.id);
  const select = scope => editor.approval(scope);
  const permission = {...f.permit(6,true),allowBulk:true};
  const run = (approval,permit=permission,options) => executeApproved(f.store,f.access,approval.id,permit,options);
  return {...f,suite,tests,select,permission,run};
}

test("API F bulk scope, three repeat runs, reversed approval, single comparison and fixture reset",async t => {
  const f = await chains(t);
  const all = f.select({method:"POST",endpoint:"/items"});
  assert.equal(all.target,f.access.origin);
  assert.equal(all.post,true);
  assert.equal(all.count,6);
  const approval = await all.approve();
  for (const bad of [{allowBulk:false},{count:2},{count:7},{allowPost:false},{target:"http://127.0.0.1:1"}])
    await assert.rejects(f.run(approval,{...f.permission,...bad}),/Unauthorised/);
  assert.equal(f.calls.length,1);
  assert.equal((await f.store.listRuns()).length,0);
  const backwards = await f.store.approve(f.w.id,2,f.suite.id,[...all.ids].reverse());
  const single = await f.select({search:"blue"}).approve();
  const references = new Set();
  for (const plan of [approval,approval,approval,backwards,single]) {
    f.items.clear(); // Trusted fixture setup, never a generated or remote operation.
    const run = await f.run(plan,plan === single ? f.permit(2,true) : f.permission);
    assert.deepEqual(run.results.map(r => r.testId),plan.testIds);
    assert.equal(f.items.size,plan.testIds.length);
    for (const r of run.results) {
      assert.equal(r.outcome,"passed");
      const [post,get] = r.steps.map(s => JSON.parse(s.response.bodyText));
      assert.deepEqual(post,get);
      assert.deepEqual(post,f.items.get(post.id));
      assert.equal(post.reference,stableId(run.id,r.testId));
      assert.equal(references.has(post.reference),false);
      references.add(post.reference);
    }
    const reopened = await createApiStore(f.root).history(run.id);
    assert.deepEqual(reopened.run,run);
    assert.equal(reopened.audits.length,plan.testIds.length);
    assert.ok(reopened.audits.every(a => a.count === 2 && a.permittedCount === plan.testIds.length*2));
    assert.deepEqual(await f.store.audit(run.id,plan.testIds[0]),reopened.audits[0]);
  }
  assert.equal(references.size,13);
  assert.equal(f.calls.length,27);
  console.log("Bulk isolation",JSON.stringify({repeats:3,reversed:true,single:true,distinct:references.size,
    operations:f.calls.length-1,reset:true}));
});

test("API F interruption after dispatch cannot publish a standalone success audit or retry a POST",async t => {
  const f = await chains(t);
  const approval = await f.select({}).approve();
  const interrupted = {...f.store,async recordExecution(result,audits) {
    assert.equal(result.results.length,3);
    assert.equal(audits.length,3);
    assert.ok(audits.every(a => a.count === 2 && a.outcome === "passed"));
    throw new Error("Simulated interruption before publication");
  }};
  await assert.rejects(executeApproved(interrupted,f.access,approval.id,f.permission),/Simulated interruption/);
  const reopened = createApiStore(f.root);
  assert.equal(f.items.size,3);
  assert.equal(f.calls.filter(c => c.method === "POST").length,3);
  assert.deepEqual(await reopened.listAudits(),[]);
  assert.deepEqual(await reopened.listRuns(),[]);
});

test("API F invalid last isolation binding denies the whole selection without overwriting literal inputs",async t => {
  const f = await chains(t,(_f,tests) => { tests[2].isolation.uniqueBodyField = "quantity"; });
  await assert.rejects(f.run(await f.select({}).approve()),/Unauthorised/);
  assert.equal(f.calls.length,1);
  assert.equal(f.items.size,0);
  const [denied] = await f.store.listAudits();
  assert.equal((await f.store.audit(denied)).testId,f.tests[2].id);
});

test("API F failure and missing capture block only their own dependent requests",async t => {
  const f = await chains(t,(_f,tests) => {
    tests[0].chain[0].captures[0].pointer = "/unknown";
    tests[1].chain[0].assertions[0].check.expected = 422;
  });
  const run = await f.run(await f.select({}).approve());
  assert.deepEqual(run.results.map(r => r.outcome),["blocked","assertion-failed","passed"]);
  assert.deepEqual(run.results.map(r => r.steps.length),[1,1,2]);
  assert.equal(f.calls.filter(c => c.method === "GET" && c.path.startsWith("/items/")).length,1);
  for (const i of [0,1]) assert.equal(run.results[i].blockedStepId,f.tests[i].chain[1].id);
  assert.equal((await f.store.history(run.id)).audits.reduce((n,a) => n+a.count,0),4);
});

async function probes(t,resource,responses) {
  const f = await lab(t,settings,responses);
  await f.prepare();
  const suite = f.w.suites[0];
  suite.tests = Array.from({length:4},() => ({...suite.tests[0],id:id(),isolation:{resource}}));
  await f.store.save(f.w,1);
  const approval = await f.store.approve(f.w.id,2,suite.id,suite.tests.map(x => x.id));
  const run = options => executeApproved(f.store,f.access,approval.id,
    {target:f.access.origin,allowBulk:true,allowPost:false,count:4},options);
  return {...f,run};
}

test("API F server independently measures parallel and resource-exclusive scheduling across runs",async t => {
  for (const resource of [undefined,"shared"]) {
    const f = await probes(t,resource,Array.from({length:8},()=>({delay:55})));
    const runs = await Promise.all([f.run(),f.run()]);
    assert.ok(runs.every(run => run.results.every(r => r.outcome === "passed")));
    assert.equal(f.meter.times.length,8);
    assert.equal(f.meter.peak,resource ? 1 : 3);
    console.log("Bulk meter",resource ?? "independent","peak",f.meter.peak,"starts",f.meter.times.length);
  }
});

test("API F cancellation and interruption expose only matched terminal audits and results",async t => {
  const f = await probes(t,"shared",[{hold:true}]);
  const controller = new AbortController();
  const started = new Promise(resolve => f.server.once("request",resolve));
  const pending = f.run({signal:controller.signal});
  await started;
  controller.abort();
  const run = await pending;
  assert.ok(run.results.every(r => r.outcome === "cancelled"));
  const folder = join(f.root,"api-workspaces");
  const files = await readdir(folder);
  assert.deepEqual(files.filter(x => /^(audit|run)-/.test(x)),["run-"+run.id+".json"]);
  const store = createApiStore(f.root);
  const {audits} = await store.history(run.id);
  assert.equal(audits.length,4);
  assert.equal(audits.reduce((n,a) => n+a.count,0),1);
  assert.equal(f.meter.times.length,1);
  const other = {...run,id:id()};
  const broken = audits.map(a => ({...a,id:other.id}));
  broken[0].outcome = "passed";
  await assert.rejects(store.recordExecution(other,broken),/Invalid/);
  await writeFile(join(folder,"."+id()+".pending"),'{"audits":[');
  const fresh = createApiStore(f.root);
  assert.deepEqual(await fresh.listRuns(),[run.id]);
  assert.deepEqual(await fresh.listAudits(),[run.id]);
  assert.deepEqual((await fresh.history(run.id)).audits,audits);
});
