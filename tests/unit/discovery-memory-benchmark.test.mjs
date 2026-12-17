import {test} from "node:test";
import assert from "node:assert/strict";
import {discoveryBenchmarkCases,scoreDiscoveryDraft} from "../../scripts/discovery-benchmark-cases.mjs";
import {pairedSchedule,summarizeComparison,conditions,selectDiscoveryCases} from "../../scripts/discovery-memory-benchmark.mjs";
const base="http://127.0.0.1:3001";
function draft(c){
 return {steps:[{action:{kind:"navigate",url:base+c.entry}},...c.expected.map(e=>({action:{kind:e.kind,target:{by:"intent",value:e.name},...(e.kind.startsWith("assert-")?{provenance:"requirements"}:{}),...("value" in e?{value:e.value}:{})}}))]};
}
test("the discovery benchmark scores exact ordered action fidelity, rejects extra actions and wrong expectations",()=>{
 for(const c of discoveryBenchmarkCases){
  const d=draft(c);
  assert.equal(scoreDiscoveryDraft(d,c,base+c.entry).passed,true);
  const extra={steps:[...d.steps,{action:{kind:"click",target:{by:"intent",value:"Unrequested"}}}]};
  assert.equal(scoreDiscoveryDraft(extra,c,base+c.entry).passed,false);
  const wrong=draft(c);wrong.steps.at(-1).action.target.value="Unrelated";
  assert.equal(scoreDiscoveryDraft(wrong,c,base+c.entry).passed,false);
  const incorrectPage=draft(c);incorrectPage.steps[0].action.url=base+"/other";
  assert.equal(scoreDiscoveryDraft(incorrectPage,c,base+c.entry).passed,false);
 }
 const c=discoveryBenchmarkCases.find(c=>c.id==="DM05"),wrong=draft(c);
 wrong.steps.find(s=>s.action.kind==="select-option").action.value="games";
 assert.equal(scoreDiscoveryDraft(wrong,c,base+c.entry).passed,false);
});
test("matched schedule balances condition order and summaries exclude incomplete triplets",()=>{
 const schedule=pairedSchedule();
 assert.equal(schedule.length,18);
 for(const condition of conditions){
  assert.equal(schedule.filter(r=>r.condition===condition).length,6);
  assert.equal(schedule.filter((r,i)=>i%3===0&&r.condition===condition).length,2);
 }
 const rows=schedule.map(r=>({...r,outcome:"GEN-VALID",schemaAccepted:true,totalTokens:100}));
 rows.find(r=>r.caseId==="DM01"&&r.condition==="off").outcome="GEN-FIDELITY-FAIL";
 rows.find(r=>r.caseId==="DM02"&&r.condition==="populated").outcome="NOT-ATTEMPTED";
 const summary=summarizeComparison(rows);
 assert.equal(summary.matchedTriplets,5);
 assert.equal(summary.populatedMinusOffPasses,1);
 assert.equal(summary.byCondition.populated.assessed,5);
 assert.equal(summary.byCondition.off.passed,5);
});

test("first-pass fidelity distinguishes one model call with deterministic repair from clean output and retries",()=>{
 const rows=[
  {caseId:"DM01",condition:"off",outcome:"GEN-VALID",schemaAccepted:true,firstAttemptAccepted:true,modelCalls:1,responseDiagnostics:[{accepted:true,repairCount:0,repairedJSON:false}]},
  {caseId:"DM02",condition:"off",outcome:"GEN-VALID",schemaAccepted:true,firstAttemptAccepted:true,modelCalls:1,responseDiagnostics:[{accepted:true,repairCount:1,repairedJSON:false}]},
  {caseId:"DM03",condition:"off",outcome:"GEN-VALID",schemaAccepted:true,firstAttemptAccepted:false,modelCalls:2},
  {caseId:"DM04",condition:"off",outcome:"GEN-FIDELITY-FAIL",schemaAccepted:true,firstAttemptAccepted:true,modelCalls:1},
  {caseId:"DM05",condition:"off",outcome:"GEN-SCHEMA-FAIL",schemaAccepted:false,firstAttemptAccepted:false,modelCalls:2},
  {caseId:"DM06",condition:"off",outcome:"NOT-ATTEMPTED"}
 ];
 const s=summarizeComparison(rows).byCondition.off;
 assert.equal(s.planned,6);assert.equal(s.assessed,5);
 assert.equal(s.firstAttemptAccepted,3);assert.equal(s.firstPassFidelity,2);
 assert.equal(s.cleanFirstPassFidelity,1);assert.equal(s.passed,3);assert.equal(s.schemaAccepted,4);
});

test("quota-aware batches preserve frozen order and condition rotation",()=>{
 assert.equal(selectDiscoveryCases().length,6);
 const cases=selectDiscoveryCases("DM05,DM03");
 assert.deepEqual(cases.map(c=>c.id),["DM03","DM05"]);
 assert.deepEqual(pairedSchedule(cases),pairedSchedule().filter(r=>["DM03","DM05"].includes(r.caseId)));
 assert.deepEqual(pairedSchedule(selectDiscoveryCases("DM03")).map(r=>r.condition),["populated","off","empty"]);
 for(const ids of ["","DM00","DM01,DM01","DM01,","DM01, DM02"])assert.throws(()=>selectDiscoveryCases(ids));
 const rows=pairedSchedule(cases).map(r=>({...r,outcome:"GEN-VALID",schemaAccepted:true}));
 const summary=summarizeComparison(rows,cases);
 assert.equal(summary.matchedTriplets,2);
 assert.equal(summary.byCondition.populated.planned,2);
});
