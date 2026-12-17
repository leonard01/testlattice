import test from "node:test";
import assert from "node:assert/strict";
import { inventoryCases, reconcile, selectOutstanding, scopes, runBatch } from "../../scripts/qa-run-batch.mjs";

const planned = ["pass","fail","timeout","skip","interrupt","pending"].map(id=>({id,file:"tests/example.spec.ts",titles:[id],expectedStatus:id==="skip"?"skipped":"passed"}));
const end = (id,status,worker=0,expectedStatus="passed")=>({event:"case-end",id,status,worker,expectedStatus,durationMs:10});
const events = [
  {event:"playwright-begin",cases:planned.map(c=>c.id)},
  end("pass","passed"),end("fail","failed"),end("fail","passed"),end("timeout","timedOut"),
  end("skip","skipped",-1,"skipped"),{event:"case-begin",id:"interrupt",worker:0},end("interrupt","interrupted")
];

test("first failures survive a successful retry; skips and unexecuted cases remain distinct",()=>{
  const result=reconcile(planned,events);
  assert.deepEqual(result.counts,{passed:2,timedOut:1,skipped:1,incomplete:1,"not-run":1});
  assert.deepEqual(result.firstFailures.map(c=>c.id),["fail","timeout"]);
  assert.deepEqual(selectOutstanding(planned,result,"continue").map(c=>c.id),["pending"]);
  assert.deepEqual(selectOutstanding(planned,result,"recheck").map(c=>c.id),["fail","timeout"]);
});

test("unexpected cases, duplicate selection and fixture loss are explicit exceptions",()=>{
  const result=reconcile(planned,[{event:"playwright-begin",cases:planned.map(()=> "pass")},end("unknown","passed"),{event:"fixture",status:"lost"}]);
  assert.equal(result.exceptions.length,3);
  assert.throws(()=>reconcile([planned[0],planned[0]],[]),/Duplicate/);
});

test("inventory preserves exact test identity and rejects discovery errors",()=>{
  const report={errors:[],suites:[{title:"tests/example.spec.ts",specs:[{id:"a",file:"tests/example.spec.ts",line:1,title:"case",tests:[{projectName:"chromium",expectedStatus:"passed"}]}]}]};
  assert.deepEqual(inventoryCases(report),[{id:"a",file:"tests/example.spec.ts",line:1,project:"chromium",titles:["case"],expectedStatus:"passed"}]);
  assert.throws(()=>inventoryCases({errors:[{}],suites:[]}),/errors/);
});

test("legacy unguarded full scope remains unavailable",async()=>{
  assert.equal(Object.hasOwn(scopes,"full"),false);
  await assert.rejects(runBatch(["full","unused"]),/Usage/);
});
