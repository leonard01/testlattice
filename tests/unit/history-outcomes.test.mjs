import {test} from "node:test";
import assert from "node:assert/strict";
import {asRunKey,batchInScope,recordedOutcome} from "../../dist/history-outcomes.js";
import {runTrends} from "../../dist/run-trends.js";

const pass={fileId:"positive",state:"finished",verdict:"passed"};
const fail={fileId:"negative-v1",state:"finished",verdict:"assertion-failed"};
const testSuite={id:"a",name:"Before rename"};
const batch={testSuite,entries:[pass,fail]};

test("membership and revision changes select whole historical batches, including zero matches",()=>{
  const snapshot=structuredClone(batch);
  const current=new Map([["negative-v2","current:a"],["positive","current:a"]]);
  assert.deepEqual(batchInScope(batch,"current:a",current,true),{currentMembers:1});
  current.set("positive","current:b");
  assert.deepEqual(batchInScope(batch,"current:a",current,true),{currentMembers:0});
  assert.deepEqual(batchInScope(batch,"current:b",current,true),{currentMembers:1});
  assert.equal(batchInScope(batch,"current:c",current,true),undefined);
  assert.equal(batchInScope(batch,"current:a",current,false),undefined);
  assert.deepEqual(batchInScope(batch,asRunKey(testSuite),current,true),{});
  assert.equal(batchInScope(batch,asRunKey({...testSuite,name:"Today"}),current,true),undefined);
  assert.deepEqual(recordedOutcome(batch.entries),{verdict:"failed",
    summary:{total:2,completed:2,passed:1,failed:1,errors:0,remaining:0}});
  assert.deepEqual(batch,snapshot);
});

test("an absent legacy verdict or incomplete set cannot imply a pass",()=>{
  const unknown={state:"finished"};
  assert.equal(recordedOutcome([pass,pass]).verdict,"passed");
  assert.equal(recordedOutcome([pass], "failed").verdict,"failed");
  assert.equal(recordedOutcome([pass,unknown]).summary.unavailable,1);
  for(const entries of [[],[pass,unknown],[pass,{state:"queued"}]])
    assert.equal(recordedOutcome(entries).verdict,"unavailable");
  const cancelled={state:"finished",verdict:"cancelled"};
  assert.equal(recordedOutcome([pass,cancelled]).verdict,"cancelled");
  assert.equal(recordedOutcome([cancelled,fail]).verdict,"failed");
  assert.equal(recordedOutcome([cancelled,{state:"error"}]).verdict,"failed");
});

test("trends distinguish legacy cancellation, current cancellation and genuine errors",()=>{
  const jobs=[{status:"execution-error",cancelled:true},{status:"cancelled"},{status:"execution-error"}]
    .map((report,i)=>({report,id:String(i),state:"finished",startedAt:"2026-12-19T12:00:00Z"}));
  const result=runTrends(jobs,new URLSearchParams("through=2026-12-19"));
  assert.deepEqual(result.days.at(-1).counts,{passed:0,"assertion-failed":0,"execution-error":1,cancelled:2});
  assert.equal(jobs[0].report.status,"execution-error");
});
