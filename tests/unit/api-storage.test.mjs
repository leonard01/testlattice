import test from "node:test";
import assert from "node:assert/strict";
import {randomUUID as id} from "node:crypto";
import {mkdtemp, readFile, readdir, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {createApiStore} from "../../dist/api/store.js";
import {listSavedFiles} from "../../dist/site-storage.js";

async function setup(t) {
  const root = await mkdtemp(join(tmpdir(),"api-storage-"));
  t.after(() => rm(root,{recursive:true,force:true}));
  const folder = join(root,"api-workspaces");
  const store = createApiStore(root);
  const spec = {id:id(), revision:1, source:{kind:"file",name:"orders.yaml"},
    dialect:"openapi-3.0", digest:"a".repeat(64)};
  const config = {id:id(),name:"All",seed:17,limit:5000,techniques:"complete",
    variance:"high",combinations:"pairwise"};
  const capture = {id:id(),pointer:"/id",type:"number"};
  const post = {id:id(),name:"Create",method:"POST",path:"/orders",parameters:[],
    body:{lines:[{quantity:2}]},auth:{kind:"basic",credentialId:id(),revision:2}};
  const get = {id:id(),name:"Read",method:"GET",path:"/orders/{id}",
    parameters:[{in:"path",name:"id",value:{captureId:capture.id}}]};
  const step = (request,expected,captures) => ({id:id(),requestId:request.id,captures,
    assertions:[{id:id(),origin:"documented",check:{kind:"status",op:"eq",expected}}]});
  const journey = {id:id(),name:"Read it back",reviewRequired:false,
    chain:[step(post,201,[capture]),step(get,200,[])]};
  const suite = {id:id(),name:"Orders",tests:[journey]};
  const w = {id:id(),name:"Local demo",baseUrl:"https://example.invalid",specifications:[spec],
    configurations:[config],requests:[post,get],suites:[suite]};
  const approval = () => store.approve(w.id,1,suite.id,[journey.id]);
  const generation = {specificationId:spec.id,configurationId:config.id,generatorVersion:"example",
    operation:{method:"POST",path:"/orders"},variations:[{technique:"boundary",field:"quantity",constraint:"minimum"}]};
  function run(approvalId) {
    return {id:id(),schemaVersion:1,kind:"api-run",approvalId,startedAt:new Date().toISOString(),
      durationMs:37,results:[{testId:journey.id,outcome:"passed",steps:journey.chain.map((s,i) => ({
        stepId:s.id,statusCode:i ? 200 : 201,durationMs:10,responseBytes:22,
        assertions:[{assertionId:s.assertions[0].id,passed:true}],
      }))}]};
  }
  return {root,folder,store,w,post,get,journey,suite,approval,run,generation};
}

test("API storage reopens typed records and preserves approved requests and as-run evidence", async t => {
  const {root,store,w,post,journey,approval,run} = await setup(t);
  const first = structuredClone(w);
  const saving = store.save(w,0);
  post.body.lines[0].quantity = 9;
  await saving;
  const approved = await approval();
  const result = run(approved.id);
  await store.recordRun(result);
  journey.name = "Edited";
  w.configurations[0].seed = 42;
  await store.save(w,1);
  const reopened = createApiStore(root);
  assert.deepEqual(await reopened.list(),[{id:w.id,revision:2}]);
  assert.deepEqual((await reopened.open(w.id)).workspace,w);
  assert.deepEqual(await reopened.listApprovals(),[approved.id]);
  assert.deepEqual(await reopened.listRuns(),[result.id]);
  const original = await reopened.history(result.id);
  assert.deepEqual(original.workspace,first);
  assert.deepEqual(original.run,result);
  assert.deepEqual(original.coverage.map(c => [c.method,c.observedStatus]),[["POST",201],["GET",200]]);
  await assert.rejects(store.recordRun({...result,durationMs:0}),/already exists/);
  assert.deepEqual((await reopened.history(result.id)).run,result);
});

test("API storage never changes legacy UI files or presents API records as runnable browser tests", async t => {
  const {root,store,w} = await setup(t);
  const legacy = join(root,"test-suites.json");
  const original = '{"schemaVersion":1,"suites":[],"memberships":[]}';
  await writeFile(legacy,original);
  assert.deepEqual(await store.list(),[]);
  assert.deepEqual(await readdir(root),["test-suites.json"]);
  await store.save(w,0);
  assert.deepEqual(await listSavedFiles(root),[]);
  assert.equal(await readFile(legacy,"utf8"),original);
});

test("API storage rejects stale and concurrent changes without replacing either committed revision", async t => {
  const {root,store,w,folder} = await setup(t);
  await store.save(w,0);
  const writers = [store,createApiStore(root)];
  const attempts = await Promise.allSettled(writers.map((s,i) => s.save({...w,name:"Edit "+i},1)));
  assert.equal(attempts.filter(a => a.status === "fulfilled").length,1);
  assert.match(attempts.find(a => a.status === "rejected").reason.message,/already exists/);
  const winner = attempts.find(a => a.status === "fulfilled").value;
  await assert.rejects(store.save(w,1),/already exists/);
  await writeFile(join(folder,".interrupted.pending"),"{");
  assert.deepEqual(await store.open(w.id),winner);
  assert.deepEqual((await store.open(w.id,1)).workspace,w);
  assert.equal((await readdir(folder)).length,3);
});

test("API regeneration commits a new suite atomically and cannot replace a manual case", async t => {
  const {store,w,journey,post,generation} = await setup(t);
  await store.save(w,0);
  const request = {...post,id:id()};
  const batch = {id:id(),name:"Generated",tests:[{...journey,generated:generation,
    chain:[{...journey.chain[0],requestId:request.id}]}]};
  await assert.rejects(store.appendGeneration(w.id,1,batch,[request]),/Invalid/);
  assert.deepEqual((await store.open(w.id)).workspace,w);
  batch.tests[0].id = id();
  await assert.rejects(store.appendGeneration(w.id,1,batch,[]),/Invalid/);
  await store.appendGeneration(w.id,1,batch,[request]);
  const saved = (await store.open(w.id)).workspace;
  assert.deepEqual(saved.suites,[w.suites[0],batch]);
  assert.deepEqual(saved.requests,[...w.requests,request]);
  const approval = await store.approve(w.id,2,batch.id,[batch.tests[0].id]);
  assert.deepEqual((await store.approved(approval.id)).tests[0].generated,generation);
});

test("API storage rejects sensitive fields, malformed inputs and unresolved references before writing", async t => {
  const {store,w,root,generation} = await setup(t);
  for (const change of [
    x => x.baseUrl = "https://demo:synthetic-marker@example.invalid/",
    x => x.baseUrl += "?key=synthetic-marker",
    x => x.requests[0].auth.password = "synthetic-marker",
    x => x.requests[0].parameters.push({in:"header",name:"Authorization",value:"synthetic-marker"}),
    x => x.requests[0].body = {nested:[{api_key:"synthetic-marker"}]},
    x => x.requests[0].body = {nested:[{data:"Bearer synthetic-marker"}]},
    x => x.requests[0].body = {quantity:NaN},
    x => x.requests[0].method = "PATCH",
    x => x.requests[0].path = "//other.invalid",
    x => x.requests[0].id = "../outside",
    x => x.configurations[0].limit = 5001,
    x => x.requests[1].parameters[0].value.captureId = id(),
    x => x.suites[0].tests[0].chain.reverse(),
    x => x.suites[0].tests[0].generated = {...generation,specificationId:id()},
  ]) {
    const data = structuredClone(w);
    change(data);
    await assert.rejects(store.save(data,0),e => /Invalid/.test(e.message) && !e.message.includes("synthetic-marker"));
  }
  assert.deepEqual(await readdir(root),[]);
  await assert.rejects(store.open("../test-suites",1),/Invalid/);
});

test("API approval requires known unique cases and explicit or documented expectations", async t => {
  const {store,w,journey,suite} = await setup(t);
  for (const [i,origin] of ["observed","inferred","human-confirmed","documented"].entries()) {
    journey.chain[0].assertions[0].origin = origin;
    journey.reviewRequired = i === 2;
    if (i === 3) journey.chain[0].assertions = [];
    await store.save(w,i);
    await assert.rejects(store.approve(w.id,i+1,suite.id,[journey.id]),/Review/);
  }
  for (const ids of [[],[id()],[journey.id,journey.id]]) {
    await assert.rejects(store.approve(w.id,4,suite.id,ids));
  }
  assert.deepEqual(await store.listApprovals(),[]);
});

test("API results reject missing, duplicated, out-of-order, sensitive and false-pass evidence", async t => {
  const {store,w,approval,run} = await setup(t);
  await store.save(w,0);
  const {id:approved} = await approval();
  for (const change of [
    r => r.testId = id(),
    r => r.steps.pop(),
    r => r.steps.reverse(),
    r => r.steps[0].assertions = [],
    r => r.steps[1].assertions[0].assertionId = id(),
    r => r.steps[1].assertions[0].passed = false,
    r => r.steps[1].assertions.push(r.steps[1].assertions[0]),
    r => delete r.steps[1].statusCode,
    r => r.steps[0].body = "synthetic-marker",
    r => r.outcome = "skipped",
    r => r.outcome = "assertion-failed",
  ]) {
    const input = run(approved);
    change(input.results[0]);
    await assert.rejects(store.recordRun(input),/Invalid/);
  }
  assert.deepEqual(await store.listRuns(),[]);
});

test("API history distinguishes observed assertion failures from unexecuted steps", async t => {
  const {store,w,approval,run} = await setup(t);
  await store.save(w,0);
  const {id:approved} = await approval();
  for (const outcome of ["blocked","skipped","cancelled","execution-error","assertion-failed"]) {
    const input = run(approved);
    const result = input.results[0];
    result.outcome = outcome;
    result.steps = [];
    if (outcome === "assertion-failed") {
      result.steps.push({...run(approved).results[0].steps[0],statusCode:400,
        assertions:[{assertionId:w.suites[0].tests[0].chain[0].assertions[0].id,passed:false}]});
    }
    await store.recordRun(input);
    const {coverage} = await store.history(input.id);
    assert.deepEqual(coverage.map(row => row.outcome),[outcome,outcome]);
    assert.deepEqual(coverage.map(row => row.observedStatus),[outcome === "assertion-failed" ? 400 : undefined,undefined]);
  }
});

test("API storage fails closed on incompatible or modified snapshots and keeps original bytes", async t => {
  const {store,w,approval,folder} = await setup(t);
  const record = await store.save(w,0);
  const approved = await approval();
  const file = join(folder,"workspace-"+w.id+"-1.json");
  record.workspace.name = "Changed";
  await writeFile(file,JSON.stringify(record));
  await assert.rejects(store.approved(approved.id),/Invalid/);
  for (const content of ["{", JSON.stringify({...record,schemaVersion:99})]) {
    await writeFile(file,content);
    await assert.rejects(store.open(w.id),/unsupported/);
    await assert.rejects(store.save(w,1),/unsupported/);
    assert.equal(await readFile(file,"utf8"),content);
  }
});

test("Named suites pin revisions separately from recovery, approval, dependent requests and history",async t=>{
  const {root,store,w,journey,approval,run}=await setup(t);
  await store.save(w,0);
  const first=structuredClone(w);
  assert.equal((await store.directory()).latest.size,0);
  const saved=await store.nameSuite(w.id,1,0,"save","Weekly orders");
  const pin=await approval(),result=run(pin.id);
  await store.recordRun(result);
  const before=await store.history(result.id);
  journey.name="An unsaved edit";
  await store.save(w,1);
  const second={...w,id:id()};
  await store.save(second,0);
  await assert.rejects(store.nameSuite(second.id,1,0,"save"," weekly orders "));
  await assert.rejects(store.nameSuite(second.id,1,0,"save","  "));
  await assert.rejects(store.nameSuite(w.id,1,saved.sequence,"save",""));
  await store.nameSuite(second.id,1,0,"save","Returns");
  const reopened=createApiStore(root);
  const renamed=await reopened.nameSuite(w.id,2,saved.sequence,"rename","Orders");
  assert.equal(renamed.revision,1);
  await assert.rejects(store.nameSuite(w.id,2,saved.sequence,"delete",""));
  await reopened.nameSuite(w.id,2,renamed.sequence,"restore","");
  assert.deepEqual((await store.open(w.id)).workspace,first);
  assert.deepEqual((await store.open(w.id,2)).workspace,w);
  assert.equal((await store.executionHistory(0,20,second.id)).total,0);
  assert.equal((await store.executionHistory(0,20,w.id)).total,1);
  await reopened.nameSuite(w.id,3,renamed.sequence,"delete","");
  await assert.rejects(store.nameSuite(w.id,3,renamed.sequence,"save",""));
  assert.deepEqual(await store.history(result.id),before);
  assert.deepEqual(await store.approval(pin.id),pin);
  assert.equal((await store.directory()).latest.get(second.id).name,"Returns");
  assert.deepEqual((await store.open(second.id)).workspace,second);
});
