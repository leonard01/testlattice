import {test} from "node:test";
import {makeExecutionApproval} from "../../dist/execution-approval.js";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {mkdtemp,readFile,readdir,writeFile,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {makeExecutionTransition,recordExecutionTransitions,getExecutionTransitionHints,classifyTransitionObservation,retainApprovedTransitions} from "../../dist/execution-transition-memory.js";
const origin="https://example.test",hash=s=>createHash("sha256").update(s).digest("hex");
const now=new Date().toISOString();
const approved=()=>makeExecutionApproval("8f22b9ae-9d52-4bca-8293-8b9bc87025df",{status:"passed",steps:[{id:"click",status:"passed"}]},"click");
const state=(name,kind="button")=>{
 const controls=[{index:0,kind,visible:true,disabled:false,nameFingerprint:hash(origin+"\0"+name)}];
 return {source:"execution-dom-observation",siteOrigin:origin,status:"observed",
  pageFingerprint:hash(origin+"/"),requestedPageFingerprint:hash(origin+"/"),stateFingerprint:hash(JSON.stringify(controls)),
  observedAt:now,controls};
};
test("execution transitions require complete same-origin observations and an exact unique button",()=>{
 const before=state("Open settings"),after=state("Settings ready","heading");
 assert.ok(makeExecutionTransition(before,after,origin,"Open settings"));
 for(const variant of [{...before,source:"guided-dom-observation"},{...before,status:"partial"},
  {...before,siteOrigin:"https://other.test"},{...before,controls:[...before.controls,{...before.controls[0],index:1}]},
  {...before,controls:[{...before.controls[0],disabled:true}]},state("Open settings","link")])
  assert.equal(makeExecutionTransition(variant,after,origin,"Open settings"),null);
 assert.equal(makeExecutionTransition(before,before,origin,"Open settings"),null);
 assert.equal(makeExecutionTransition(before,after,origin,"Wrong name"),null);
});
test("only fully passing runs persist deduplicated structural evidence",async()=>{
 const root=await mkdtemp(join(tmpdir(),"execution-transitions-"));
 try{
  const observation=makeExecutionTransition(state("Open settings"),state("Settings ready","heading"),origin,"Open settings");
  const failed={status:"assertion-failed",steps:[{status:"passed"},{status:"assertion-failed"}]};
  assert.equal(await recordExecutionTransitions(root,origin,failed,[observation]),0);
  await assert.rejects(readdir(join(root,"execution-transition-memory")),{code:"ENOENT"});
  const passed={status:"passed",steps:[{status:"passed"},{status:"passed"}]};
  await recordExecutionTransitions(root,origin,passed,[observation]);
  await recordExecutionTransitions(root,origin,passed,[observation]);
  const folder=join(root,"execution-transition-memory");
  const raw=await readFile(join(folder,(await readdir(folder))[0]),"utf8");
  assert.equal(JSON.parse(raw).transitions.length,1);
  assert.ok(!raw.includes("Open settings")&&!raw.includes("Settings ready"));
 }finally{await rm(root,{recursive:true,force:true});}
});

test("execution retrieval requires a matching first click, new visible requested subject, fresh unanimous evidence and exact page",async()=>{
 const root=await mkdtemp(join(tmpdir(),"execution-hints-"));
 const report={status:"passed",steps:[{status:"passed"}]};
 const before=state("Open settings"),after=state("Manage notifications","link");
 const get=(text="Click Open settings. Click Manage notifications.",url=origin+"/")=>getExecutionTransitionHints(root,url,text);
 try{
  await recordExecutionTransitions(root,origin,report,[makeExecutionTransition(before,after,origin,"Open settings")]);
  assert.deepEqual(await get(),[]);
  assert.equal(await classifyTransitionObservation(root,origin,makeExecutionTransition(before,after,origin,"Open settings")),"stale");
  await retainApprovedTransitions(root,origin,[makeExecutionTransition(before,after,origin,"Open settings")],approved());
  assert.deepEqual((await get()).map(JSON.parse),[{control:"Manage notifications",observedKind:"link",context:"historical observed subsequent state",previousControl:"Open settings",previousInteraction:"observed successful button click",provenance:"successful-run-observation"}]);
  for(const text of ["Click Manage notifications.","Click Open settings. Do not click Manage notifications.","Verify Open settings. Click Manage notifications.","Click Open settings. Click Something else. Click Manage notifications.","Click open settings. Click Manage notifications."])assert.deepEqual(await get(text),[]);
  assert.deepEqual(await get(undefined,origin+"/other"),[]);
  await retainApprovedTransitions(root,origin,[makeExecutionTransition(before,state("Manage notifications","button"),origin,"Open settings")],approved());
  assert.deepEqual(await get(),[]);
 }finally{await rm(root,{recursive:true,force:true});}
});

test("transition candidates compare exact starting state and trigger without retaining observations",async()=>{
 const root=await mkdtemp(join(tmpdir(),"transition-approval-"));
 try{
  const before=state("Open settings");
  const after=state("Settings ready","heading");
  const observation=makeExecutionTransition(before,after,origin,"Open settings");
  const alternative=makeExecutionTransition(before,state("Other settings","heading"),origin,"Open settings");
  const classify=(value=observation)=>classifyTransitionObservation(root,origin,value);
  assert.equal(await classify(),"new");
  await assert.rejects(readdir(join(root,"execution-transition-memory")),{code:"ENOENT"});
  await retainApprovedTransitions(root,origin,[observation],approved());
  assert.equal(await classify(),"known");
  assert.equal(await classify(alternative),"conflict");
  const folder=join(root,"execution-transition-memory");
  const path=join(folder,(await readdir(folder))[0]);
  const raw=await readFile(path,"utf8");
  assert.equal(await classify(),"known");
  assert.equal(await readFile(path,"utf8"),raw);
  const old=JSON.parse(raw);
  old.transitions[0].before.observedAt=old.transitions[0].after.observedAt="2000-01-01T00:00:00.000Z";
  await writeFile(path,JSON.stringify(old));
  assert.equal(await classify(),"stale");
  await writeFile(path,"{}");
  assert.equal(await classify(),"unavailable");
 }finally{await rm(root,{recursive:true,force:true});}
});

test("approved transition retains contextual provenance on disk",async()=>{
 const root=await mkdtemp(join(tmpdir(),"transition-provenance-"));
 try{
  const approval=makeExecutionApproval("8f22b9ae-9d52-4bca-8293-8b9bc87025df",{status:"assertion-failed",steps:[{id:"secret navigation",status:"passed"},{id:"click",status:"passed"},{id:"verify",status:"assertion-failed"}]},"click");
  const observation=makeExecutionTransition(state("Open settings"),state("Settings ready","heading"),origin,"Open settings");
  await retainApprovedTransitions(root,origin,[observation],approval);
  const folder=join(root,"execution-transition-memory");
  const raw=await readFile(join(folder,(await readdir(folder))[0]),"utf8");
  assert.deepEqual(JSON.parse(raw).transitions[0].approval,approval);
  assert.ok(!raw.includes("secret navigation"));
 }finally{await rm(root,{recursive:true,force:true});}
});
