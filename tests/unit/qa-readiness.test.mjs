import {spawnSync} from "node:child_process";
import {test} from "node:test";
import assert from "node:assert/strict";
import {checkRecord,digest,gates,requireApproval} from "../../scripts/qa-readiness.mjs";
import {assertMandatory, reconcile, selectOutstanding, writeSummary} from "../../scripts/qa-run-batch.mjs";
import { mkdtempSync,readFileSync,rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("standalone preflight loads independently of the batch entrypoint and rejects unknown flags",()=>{
  const run=spawnSync(process.execPath,["scripts/qa-readiness.mjs","--invalid"],{encoding:"utf8"});
  assert.equal(run.status,1);
  assert.match(run.stderr,/Usage: node scripts\/qa-readiness\.mjs/);
});

// Only exercise the pure decision with synthetic pins. Never create a live approval.
const pin={commit:"a".repeat(40),tree:"b".repeat(40),profile:"performance",tests:"tests",tooling:"runner",inventory:"inventory",count:2};
const evidence="https://github.com/leonard01/testlattice/issues/1";
const record={schemaVersion:2,publicSha:pin.commit,publicTree:pin.tree,pin,
  gates:Object.fromEntries(gates.map(k=>[k,{status:"accepted",evidence:k==="publicSource"?"https://github.com/leonard01/testlattice/commit/"+pin.commit:evidence}])),approval:{fullRegression:true,maintainer:"leonard01",commit:pin.commit,evidence}};

test("public preflight binds the exact source, tests, profile, external approval digest and every gate",()=>{
  const json=JSON.stringify(record);
  const env={GITHUB_ACTIONS:"true",GITHUB_REPOSITORY:"leonard01/testlattice",GITHUB_SHA:pin.commit,QA_PUBLIC:"true",
    QA_APPROVAL_SHA256:digest(json),QA_READINESS_JSON:json};
  assert.equal(requireApproval(pin,env),true);
  assert.equal(checkRecord(record,pin,false),true);
  for (const key of Object.keys(pin)) assert.throws(()=>requireApproval({...pin,[key]:"different"},env));
  for (const key of gates) assert.throws(()=>checkRecord({...record,gates:{...record.gates,[key]:{status:"pending"}}},pin,true));
  assert.throws(()=>checkRecord({...record,approval:{...record.approval,fullRegression:false}},pin,true));
  assert.throws(()=>checkRecord({...record,publicTree:"d".repeat(40)},pin,true));
  for (const patch of [{GITHUB_REPOSITORY:"someone/private"},{QA_READINESS_JSON:""},{QA_APPROVAL_SHA256:""},{QA_READINESS_JSON:json+" "},{GITHUB_SHA:"other"},{QA_PUBLIC:"false"}])
    assert.throws(()=>requireApproval(pin,{...env,...patch}));
  assert.throws(()=>requireApproval(pin,{}));
});

test("local and hosted release checks require review of the exact public checkout",()=>{
  const {publicSource,...other}=record.gates;
  for (const hosted of [true,false]) {
    for (const patch of [
      {schemaVersion:1}, {publicSha:"d".repeat(40)}, {publicTree:"d".repeat(40)},
      {gates:other}, {gates:{...other,publicSource:{...publicSource,evidence:publicSource.evidence.replace(pin.commit,"d".repeat(40))}}}
    ]) assert.throws(()=>checkRecord({...record,...patch},pin,hosted));
  }
});

test("a missing, skipped or duplicate mandatory case prevents approval",()=>{
  const cases=[{id:"a",file:"one.spec.ts",titles:["one"],expectedStatus:"passed"}];
  const baseline={cases:[{id:"one.spec.ts › one"}]};
  assert.doesNotThrow(()=>assertMandatory(cases,baseline));
  assert.throws(()=>assertMandatory([],baseline));
  assert.throws(()=>assertMandatory([...cases,...cases],baseline));
  assert.throws(()=>assertMandatory([{...cases[0],expectedStatus:"skipped"}],baseline));
});

test("separate failure and continuation evidence never converts the original failure into a pass",()=>{
  const cases=["success","failure","interrupted","unstarted"].map(id=>({id,file:"fixture.spec.ts",titles:[id],expectedStatus:"passed"}));
  const events=[{event:"playwright-begin",cases:cases.map(c=>c.id)},{event:"history",directory:"synthetic"},
    ...["passed","failed","interrupted"].flatMap((status,i)=>[
      {event:"case-begin",worker:0,id:cases[i].id},
      {event:"case-end",worker:0,id:cases[i].id,status,expectedStatus:"passed",durationMs:i+2,errors:status==="failed"?["visible assertion failed"]:[]}]),
    {event:"playwright-end",status:"interrupted"}];
  const dir=mkdtempSync(join(tmpdir(),"qa-diagnostic-"));
  try {
    const first=writeSummary(dir,{scope:"synthetic",profile:"low-spec",commit:pin.commit,mode:"initial"},cases,events,{code:1});
    const failed=selectOutstanding(cases,first,"recheck");
    const pending=selectOutstanding(cases,first,"continue");
    assert.deepEqual(failed.map(c=>c.id),["failure"]);
    assert.deepEqual(pending.map(c=>c.id),["unstarted"]);
    const before=readFileSync(join(dir,"summary.json"),"utf8");
    const retry=reconcile(failed,[{event:"case-end",id:"failure",worker:0,status:"passed",expectedStatus:"passed"}]);
    assert.equal(retry.counts.passed,1);
    assert.equal(JSON.parse(before).firstFailures.length,1);
    assert.equal(JSON.parse(readFileSync(join(dir,"slowest.json")))[0].id,"interrupted");
    assert.match(readFileSync(join(dir,"failures.json"),"utf8"),/visible assertion failed/);
    assert.throws(()=>writeSummary(dir,{scope:"synthetic"},failed,events,{code:0}));
    assert.equal(readFileSync(join(dir,"summary.json"),"utf8"),before);
  } finally {rmSync(dir,{recursive:true,force:true});}
});
