import {test} from "node:test";
import assert from "node:assert/strict";
import {validateSelection} from "../../scripts/qa-reconciliation.mjs";
import {checkRecord,digest,gates} from "../../scripts/qa-readiness.mjs";
const commit="a".repeat(40),tree="b".repeat(40);
const cases=["pass","fail","impact","carry"].map((id,i)=>({id,file:"fixture.spec.ts",line:i+1,project:"chromium",titles:[id],expectedStatus:"passed"}));
const fingerprint={runner:"synthetic"};
const inventory=digest(JSON.stringify(cases));
const originalPin={commit,tree,inventory,count:cases.length,profile:"performance",tooling:digest(JSON.stringify(fingerprint))};
const plan={schemaVersion:3,scope:"release",mode:"initial",continuationOf:null,commit,profile:"performance",fingerprint,inventoryHash:inventory,inventoryIds:cases.map(c=>c.id),selected:cases};
const events=[{event:"process-start",commit,cases:4},{event:"playwright-begin",cases:cases.map(c=>c.id)},{event:"history"},
  ...cases.flatMap(c=>[{event:"case-begin",id:c.id,worker:0,retry:0},{event:"case-end",id:c.id,worker:0,retry:0,status:c.id==="fail"?"failed":"passed",expectedStatus:"passed"}]),
  {event:"playwright-end",status:"failed"},{event:"process-end",code:1,signal:null}];
const record={reconciliation:{baseline:{commit,tree,inventory,runId:"1",attempt:"1",artifactId:"2",artifactSha256:"f".repeat(64)},impactIds:["impact"],changedPaths:["src/example.ts"],impactReview:"Reviewed affected behavior"}};
const select=(r=record,c=cases,p=originalPin,b=plan,e=events,paths=["src/example.ts"])=>validateSelection(r,c,p,b,e,paths);
test("reconciliation includes original failures and reviewed impact, not unrelated passes",()=>{
  const result=select();
  assert.deepEqual(result.selected.map(c=>c.id),["fail","impact"]);
  assert.deepEqual(result.originalCounts,{passed:3,failed:1});
  assert.deepEqual(result.failed,["fail"]);
  assert.deepEqual(select(record,cases.map(c=>({...c,line:c.line+10}))).failed,["fail"]);
});
test("reconciliation rejects changed identities, stale pin, incomplete execution and unreviewed changes",()=>{
  assert.throws(()=>select(record,cases.slice(1)));
  assert.throws(()=>select(record,cases.map(c=>({...c,titles:["changed"]}))));
  assert.throws(()=>select(record,cases,{...originalPin,tree:"c".repeat(40)}));
  assert.throws(()=>select(record,cases,originalPin,{...plan,mode:"recheck"}));
  assert.throws(()=>select(record,cases,originalPin,plan,events.filter(e=>e.id!=="carry")));
  assert.throws(()=>select(record,cases,originalPin,plan,events,["src/other.ts"]));
  assert.throws(()=>select({...record,reconciliation:{...record.reconciliation,impactIds:["unknown"]}}));
  assert.throws(()=>select({...record,reconciliation:{...record.reconciliation,impactIds:["pass","carry","impact"]}}));
});
test("reconciliation requires paired, ordered evidence and a consistent verdict",()=>{
  const change=(name,fields)=>events.map(e=>e.event===name?{...e,...fields}:e);
  const missing=events.filter(e=>e.event!=="case-begin");
  for (const ledger of [missing, change("case-end",{worker:1}), change("case-end",{expectedStatus:"failed"}),
      change("case-begin",{retry:1}), change("playwright-end",{status:"passed"}),
      [...events.slice(0,4),events[3],...events.slice(4)], [...events].reverse()]) {
    assert.throws(()=>select(record,cases,originalPin,plan,ledger),/Reconciliation blocked/);
  }
});
test("reconciliation approval cannot authorise a full run or vice versa",()=>{
  const pin={commit:"d".repeat(40),tree:"e".repeat(40),profile:"performance",tests:"tests",tooling:"tooling",inventory:"inventory",count:4};
  const evidence="https://github.com/leonard01/testlattice/issues/1";
  const base={schemaVersion:2,publicSha:pin.commit,publicTree:pin.tree,pin,gates:Object.fromEntries(gates.map(k=>[k,{status:"accepted",evidence:k==="publicSource"?"https://github.com/leonard01/testlattice/commit/"+pin.commit:evidence}])),approval:{maintainer:"leonard01",commit:pin.commit,evidence,fullRegression:false,reconciliation:true}};
  assert.equal(checkRecord(base,pin,true,"reconcile"),true);
  assert.throws(()=>checkRecord(base,pin,true));
  assert.throws(()=>checkRecord({...base,approval:{...base.approval,fullRegression:true,reconciliation:false}},pin,true,"reconcile"));
  assert.throws(()=>checkRecord(base,{...pin,commit:"a".repeat(40)},true,"reconcile"));
});
