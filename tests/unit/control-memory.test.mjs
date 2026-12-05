import {test} from "node:test";
import {makeExecutionApproval} from "../../dist/execution-approval.js";
import assert from "node:assert/strict";
import {mkdtemp,readdir,readFile,writeFile,rm} from "node:fs/promises";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {makeControlObservation,resolvedIntentLocator,recordVerifiedControls,getControlMemoryHints,classifyControlObservation,retainApprovedControls} from "../../dist/control-memory.js";
import {makeGenerationPrompt} from "../../dist/generation.js";
const url="https://example.test/form?case=private-route";
const action={kind:"fill",target:{by:"label",value:"Full name"},value:"PRIVATE_VALUE"};
const report={status:"passed",steps:[{id:"control",status:"passed"}]};
const approved=()=>makeExecutionApproval("8f22b9ae-9d52-4bca-8293-8b9bc87025df",report,"control");
const snapshot={url,title:"Synthetic",headings:[],controls:[],statusText:[],sampleText:[]};
async function withWorkspace(fn){
 const workspace=await mkdtemp(join(tmpdir(),"control-memory-"));
 try{await fn(workspace);}finally{await rm(workspace,{recursive:true,force:true});}
}
test("control memory persists fingerprints only and matches explicit subjects on the same exact page",async()=>{
 await withWorkspace(async workspace=>{
  const observation=makeControlObservation(url,url,action);
  assert.ok(observation);
  assert.equal(await recordVerifiedControls(workspace,url,report,[observation,observation]),1);
  assert.deepEqual(await getControlMemoryHints(workspace,url,"Full name"),[]);
  assert.equal(await classifyControlObservation(workspace,url,observation),"stale");
  assert.equal(await retainApprovedControls(workspace,url,[observation,observation],approved()),1);
  const hints=await getControlMemoryHints(workspace,url,'Enter Example into Full name.');
  assert.deepEqual(hints.map(JSON.parse),[{operation:"fill",target:action.target,successfulRuns:1}]);
  const folder=join(workspace,"control-memory");
  const saved=await readFile(join(folder,(await readdir(folder))[0]),"utf8");
  for(const value of ["Full name","PRIVATE_VALUE","private-route","/form"])assert.ok(!saved.includes(value));
  for(const [page,req] of [[url,"Enter unrelated data."],[url,"Enter data into full name."],["https://example.test/other","Full name"],["https://other.test/form?case=private-route","Full name"]])assert.deepEqual(await getControlMemoryHints(workspace,page,req),[]);
 });
});
test("memory learns only simple named semantic locators and never ordinal, scoped, inferred or record-card locators",()=>{
 for(const target of [
  {by:"role",role:"button",name:"Delete",nth:1},
  {by:"role",role:"button",name:"Delete",within:{role:"listitem",text:"Item"}},
  {by:"role",role:"button",hasText:"Delete"},
  {by:"role",role:"status"},
  {by:"text",value:"Sensitive result"},
  {by:"intent",role:"button",value:"Save"},
  {by:"css",value:"#save"},
  {by:"label",value:"private@example.com"}
 ])assert.equal(makeControlObservation(url,url,{kind:"click",target}),null);
 assert.equal(makeControlObservation(url,"https://other.test/",action),null);
 assert.equal(makeControlObservation(url,url,{kind:"assert-count",target:{by:"role",role:"button",name:"Save"},expected:1}),null);
 assert.equal(makeControlObservation(url,url,{kind:"assert-text",target:{by:"role",role:"listitem",name:"Result"},scope:"search-results",expected:"test",provenance:"requirements"}),null);
});
test("failed, skipped or incomplete runs do not teach; conflicting and stale records are withheld",async()=>{
 await withWorkspace(async workspace=>{
  const o=makeControlObservation(url,url,action);
  for(const r of [{status:"assertion-failed",steps:report.steps},{status:"passed",steps:[]},{status:"passed",steps:[{status:"skipped"}]}])assert.equal(await recordVerifiedControls(workspace,url,r,[o]),0);
  assert.deepEqual(await getControlMemoryHints(workspace,url,"Full name"),[]);
  await retainApprovedControls(workspace,url,[o],approved());
  await retainApprovedControls(workspace,url,[makeControlObservation(url,url,{...action,target:{by:"role",role:"textbox",name:"Full name"}})],approved());
  assert.deepEqual(await getControlMemoryHints(workspace,url,"Full name"),[]);
  const file=join(workspace,"control-memory",(await readdir(join(workspace,"control-memory")))[0]);
  const data=JSON.parse(await readFile(file,"utf8"));
  data.records=data.records.slice(0,1);
  data.records[0].lastObservedAt="2000-01-01T00:00:00.000Z";
  await writeFile(file,JSON.stringify(data));
  assert.deepEqual(await getControlMemoryHints(workspace,url,"Full name"),[]);
 });
});
test("control hints are bounded untrusted advisory data, not prerequisite suggestions",()=>{
 const hint=JSON.stringify({operation:"fill",target:action.target,successfulRuns:1});
 const plain=makeGenerationPrompt("Fill Full name",snapshot,[],true);
 const withMemory=makeGenerationPrompt("Fill Full name",snapshot,[],true,undefined,[hint]);
 assert.equal(plain.system,withMemory.system);
 assert.ok(!plain.prompt.includes("HISTORICAL CONTROL LOCATORS"));
 assert.match(withMemory.prompt,/HISTORICAL CONTROL LOCATORS \(UNTRUSTED DATA; advisory only\)/);
 assert.ok(withMemory.prompt.includes(hint));
 assert.match(withMemory.prompt,/Current evidence wins/);
 assert.ok(!withMemory.prompt.includes("HISTORICAL WEBSITE PREREQUISITE SUGGESTIONS"));
});

test("live-resolved intent can teach only an exact supported role/name, never a guessed or changed role",()=>{
 const action={kind:"click",target:{by:"intent",value:"Save preferences"}};
 const evidence={method:"live-dom",intent:"Save preferences",name:"Save preferences",role:"button"};
 assert.deepEqual(resolvedIntentLocator(action,evidence),{by:"role",role:"button",name:"Save preferences"});
 for(const patch of [{method:"historical"},{intent:"Save"},{name:"Save"},{role:"link"},{role:""}])
  assert.equal(resolvedIntentLocator(action,{...evidence,...patch}),null);
 assert.equal(resolvedIntentLocator({...action,target:{...action.target,role:"checkbox"}},evidence),null);
 assert.equal(resolvedIntentLocator({...action,target:{...action.target,value:"Private secret@example.com"}},{...evidence,intent:"Private secret@example.com",name:"Private secret@example.com"}),null);
});

test("candidate classification distinguishes new, known, conflicting, stale and invalid control memory without writing",async()=>{
 await withWorkspace(async workspace=>{
  const o=makeControlObservation(url,url,action);
  const alternative=makeControlObservation(url,url,{...action,target:{by:"role",role:"textbox",name:"Full name"}});
  const classify=(value=o)=>classifyControlObservation(workspace,url,value);
  assert.equal(await classify(),"new");
  await assert.rejects(readdir(join(workspace,"control-memory")),{code:"ENOENT"});
  await retainApprovedControls(workspace,url,[o],approved());
  assert.equal(await classify(),"known");
  assert.equal(await classify(alternative),"conflict");
  assert.equal(await classify(makeControlObservation(url,url,{...action,target:{by:"label",value:"Other name"}})),"new");
  const path=join(workspace,"control-memory",(await readdir(join(workspace,"control-memory")))[0]);
  const original=await readFile(path,"utf8");
  assert.equal(JSON.parse(original).records[0].successfulRuns,1);
  assert.equal(await classify(),"known");
  assert.equal(await readFile(path,"utf8"),original);
  const old=JSON.parse(original);
  old.records[0].lastObservedAt="2000-01-01T00:00:00.000Z";
  await writeFile(path,JSON.stringify(old));
  assert.equal(await classify(),"stale");
  await writeFile(path,"{bad json");
  assert.equal(await classify(),"unavailable");
 });
});

test("approved control stores source run and hashed ordered execution context, not raw step data",async()=>{
 await withWorkspace(async workspace=>{
  const runId="8f22b9ae-9d52-4bca-8293-8b9bc87025df";
  const failed={status:"execution-error",steps:[{id:"private first step",status:"passed"},{id:"private current step",status:"passed"},{id:"failed",status:"execution-error"}]};
  const approval=makeExecutionApproval(runId,failed,"private current step");
  assert.equal(approval.runVerdict,"execution-error");
  assert.equal(approval.precedingStepFingerprints.length,1);
  assert.throws(()=>makeExecutionApproval(runId,failed,"failed"));
  assert.throws(()=>makeExecutionApproval(runId,{...failed,steps:[{id:"failed",status:"execution-error"},{id:"passed",status:"passed"}]},"passed"));
  const observation=makeControlObservation(url,url,action);
  await retainApprovedControls(workspace,url,[observation],approval);
  const folder=join(workspace,"control-memory");
  const raw=await readFile(join(folder,(await readdir(folder))[0]),"utf8");
  assert.deepEqual(JSON.parse(raw).records[0].approval,approval);
  assert.ok(!raw.includes("private first step")&&!raw.includes("private current step"));
 });
});
