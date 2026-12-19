import {test} from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {mkdtemp,rm,readFile,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {previousFiles,readPrevious,retainPrevious} from "../../dist/standard-revisions.js";
import {checkEditorContent,projectSteps,sameSnapshot} from "../../dist/editor-projection.js";
import {prepareExecution,executionNodes} from "../../dist/visual-execution.js";
import {compileVisual} from "../../dist/visual-compiler.js";
import {createVisualStorage} from "../../dist/visual-storage.js";
import {verifyProjection,reconcileLayout,safeStandardView} from "../../demo/editor-adapter.js";
import {projectPath,sensitiveDraft} from "../../demo/visual-model.js";

const page="http://127.0.0.1:3203/?case=2&case=1", suiteId=randomUUID();
const sample=JSON.parse(await readFile("examples/add-task.json","utf8"));
const sources={pages:[page,page+"2"],flows:[]};
async function directory(t) {
  const root=await mkdtemp(join(tmpdir(),"editor-switch-"));
  t.after(()=>rm(root,{recursive:true,force:true}));
  return root;
}
function graph() {
  const blocks=[
    {kind:"Verification",assertion:"assert-count",by:"css",locator:".absent",expected:"0",page},
    {kind:"Page transition",mode:"navigate",page,destination:page+"2"},
    {kind:"Verification",assertion:"assert-text",by:"id",locator:"label",expected:"",empty:true,scope:"target",match:"exact",page:page+"2"},
    {kind:"Page transition",mode:"navigate",page:page+"2",destination:page},
    {kind:"Verification",assertion:"assert-text",by:"role",role:"heading",expected:" A ",scope:"target",match:"exact",page},
  ].map((b,i)=>({...b,key:"item-"+(i+1)}));
  const keys=["start",...blocks.map(b=>b.key),"end"];
  return {schemaVersion:1,suiteId,name:"Revisit",description:"",page,blocks:blocks.reverse(),grouping:false,expanded:[],closedVisits:[],moved:[],
    links:keys.slice(1).map((to,i)=>({from:keys[i],to})).reverse()};
}

test("4A-T01/T11 retained legacy bytes are scoped by file ancestry even with repeated definition IDs",async t=>{
  const root=await directory(t), files=[1,2,3,4].map(i=>"reviewed-170000000000"+i+"-abcd1234.json");
  for (const [i,parent] of files.slice(0,2).entries()) {
    const path=join(root,parent), bytes=JSON.stringify({...sample,version:i+1},null,2);
    await writeFile(path,bytes);
    await retainPrevious(root,files[i+1],parent,path);
    assert.equal(await readFile((await previousFiles(root,files[i+1])).get(parent),"utf8"),bytes);
  }
  assert.deepEqual([...(await previousFiles(root,files[2])).keys()],[files[1],files[0]]);
  assert.deepEqual(await readPrevious(root,files[2],files[0]),sample);
  await assert.rejects(readPrevious(root,files[3],files[0]));
  await assert.rejects(previousFiles(root,"../bad"));
});

test("4A-T02/T03/T07/T08/T10 linear switch walks links and accounts for exact expectations",async()=>{
  const data=graph(), original=structuredClone(data);
  const {rows}=await projectSteps(data,sources,"test",3);
  assert.deepEqual(rows.map(r=>r.key),["start","item-1","item-2","item-3","item-4","item-5"]);
  assert.deepEqual(rows.map(r=>r.steps[0].action.url ?? r.steps[0].action.expected),[page,0,page+"2","",page," A "]);
  assert.deepEqual(data,original);
  data.links.pop();
  await assert.rejects(projectSteps(data,sources,"test",3),/Connect Start/);
});

test("4A-T03/T09 equivalence rejects drift in bindings, timings, predecessors and definition fields",()=>{
  const before={definition:sample,bindings:[{key:"item-1",visits:[{flowRevision:9,steps:[
    {step:{id:"b",afterStepId:"a",timeoutMs:3000},componentPath:["outer","inner"],target:{selector:"#a"}}]}]}]};
  assert.equal(sameSnapshot(before,structuredClone(before)),true);
  for (const change of [
    (s,v)=>v.flowRevision++, (s,v)=>v.steps[0].step.afterStepId="c",
    (s,v)=>v.steps[0].step.timeoutMs++, (s,v)=>v.steps[0].target.selector="#b",
    (s,v)=>v.steps[0].componentPath.reverse(), s=>s.definition.steps.reverse(), s=>s.definition.id="another",
  ]) {
    const next=structuredClone(before);
    change(next,next.bindings[0].visits[0]);
    assert.equal(sameSnapshot(before,next),false);
  }
});

test("4A-T09 repeated nested instances preserve exact target, timing and predecessor per instance",async()=>{
  const id=randomUUID(), click=randomUUID(), check=randomUUID();
  const ref={id,name:"Review",url:page,stepCount:2,pageCount:1,revision:8,elementRevision:3};
  const componentPath=["Review · rev 8","Inner · rev 4"];
  const resolved={url:page,flowId:id,flowRevision:8,elementRevision:3,steps:[
    {componentPath,actionLabel:"Click",element:{identityFingerprint:"a".repeat(64),type:"button",locator:{selector:"#add"}},
      step:{id:click,elementId:randomUUID(),action:"click",timeoutMs:5000,waitForNextMs:3000}},
    {componentPath,actionLabel:"Check",step:{id:check,action:"assert-new-text",afterStepId:click,value:"Added"}},
  ]};
  const catalogue={...sources,flows:[ref],source:async()=>({pages:[resolved]})};
  const data={...graph(),blocks:["item-1","item-2"].map(key=>({key,kind:"Reusable flow",reference:ref})),
    links:[{from:"start",to:"item-2"},{from:"item-2",to:"item-1"},{from:"item-1",to:"end"}]};
  const snapshot=await compileVisual(data,catalogue,id,1);
  const {rows}=await projectSteps(data,catalogue,id,1,{...snapshot,graph:data});
  assert.deepEqual(rows.flatMap(r=>r.steps),snapshot.definition.steps);
  assert.deepEqual(rows.slice(1).map(r=>r.steps[1].id),["item-2/"+check,"item-1/"+check]);
  for (const binding of snapshot.bindings) {
    const [action,assertion]=binding.visits[0].steps;
    assert.deepEqual(action.componentPath,componentPath);
    assert.equal(action.step.waitForNextMs,3000);
    assert.equal(action.target.timeoutMs,5000);
    assert.equal(assertion.step.afterStepId,action.step.id);
  }
  // Exercise the post-authentication adapter with the persisted JSON shape.
  // HTTP tests separately require a valid server signature and file identity.
  const frozen=JSON.parse(JSON.stringify({...snapshot,graph:data,signature:"adapter-only"}));
  resolved.steps[0].element.identityFingerprint="b".repeat(64);
  const {targets,capture}=prepareExecution(frozen);
  for(const key of ["item-1/","item-2/"]) {
    assert.equal(targets.get(key+click).identityFingerprint,"a".repeat(64));
    assert.equal(targets.get(key+click).timeoutMs,5000);
    assert.equal(capture.readinessWaits.get(key+check),3000);
    assert.deepEqual(capture.approved.paths.get(key+click),componentPath);
    assert.ok(capture.approved.newText.has(key+check));
  }
  assert.deepEqual(executionNodes(frozen).slice(1).map(n=>n.meta.instance),["item-2","item-2","item-1","item-1"]);
  for(const mutate of [
    x=>delete x.bindings[0].visits[0].steps[0].target,
    x=>x.bindings[1].visits[0].steps[1].step.afterStepId=randomUUID(),
    x=>x.bindings.reverse(),x=>x.definition.steps.pop(),x=>delete x.signature,
  ]) {
    const changed=structuredClone(frozen);
    mutate(changed);
    assert.throws(()=>prepareExecution(changed));
  }
  await assert.rejects(projectSteps(data,catalogue,id,1,{...snapshot,graph:data}),/bindings have changed/);
  await assert.rejects(projectSteps(data,{...catalogue,flows:[]},id,1));
});

test("4A-T04 placement retains moved cards, removes obsolete IDs and resolves collisions",()=>{
  const old=new Map([["keep",{x:0,y:120}],["deleted",{x:0,y:0}]]);
  const initial=new Map([["new",{x:0,y:128}],["keep",{x:0,y:0}]]);
  const result=reconcileLayout(initial,old,222,88);
  assert.deepEqual(result.get("keep"),old.get("keep"));
  assert.equal(result.has("deleted"),false);
  assert.ok(result.get("new").y>=208);
  assert.deepEqual(reconcileLayout(initial,old,222,88),result);
});

test("4A-T06/T07/T10/T13 ordinary projection checks identities, advanced targets and unsafe inputs",()=>{
  const view={definition:structuredClone(sample)};
  view.definition.steps.push({id:"extra",description:"Scoped",action:{kind:"assert-text",expected:" ",provenance:"requirements",
    target:{by:"role",role:"heading",nth:0,within:{role:"group",text:"Card"}}}});
  const rows=projectPath([{key:"standard",view}],new Set());
  verifyProjection(view,rows);
  assert.throws(()=>verifyProjection(view,rows.slice(2)));
  safeStandardView(view,sensitiveDraft);
  view.definition.steps[1].action={kind:"fill",target:{by:"label",value:"Password"},value:"synthetic"};
  assert.throws(()=>safeStandardView(view,sensitiveDraft),/credential/);
  assert.throws(()=>checkEditorContent(view.definition),/Sensitive/);
  assert.equal(view.definition.steps[1].action.value,"synthetic");
  view.definition.steps[1].action={kind:"unsupported"};
  assert.throws(()=>safeStandardView(view,sensitiveDraft),/Step 2/);
});

test("4A-T05/T12/T15 switching does not issue tickets, write drafts or bypass stale stamps",async t=>{
  const root=await directory(t);
  const {handle,list}=createVisualStorage(root,async()=>sources,async()=>{});
  const data={suiteId,graph:graph()};
  const result=await handle("steps",data);
  assert.deepEqual(Object.keys(result),["rows"]);
  assert.deepEqual(await list(suiteId),[]);
  const {record}=await handle("save",data);
  const saved={...data,testId:record.testId,stamp:record.stamp};
  const {ticket}=await handle("validate",saved);
  await handle("steps",saved);
  const {record:head}=await handle("approve",{...saved,ticket});
  await assert.rejects(handle("steps",saved),/stale/);
  await assert.rejects(handle("approve",{...saved,ticket}),/stale/);
  const next={...data,testId:record.testId,base:head.fileId};
  assert.deepEqual(await handle("steps",next),result);
  const {ticket:prior}=await handle("validate",next);
  next.graph.blocks[0].expected="new";
  await handle("steps",next);
  await assert.rejects(handle("approve",{...next,ticket:prior}),/changed/);
  assert.equal((await list(suiteId)).length,1);
});
