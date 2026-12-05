import {test} from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {saveApplicationDiscovery} from "../../dist/application-discovery.js";
import {newDiscoverySequence,appendDiscoveryCapture,attestDiscoveryClick,saveDiscoverySequence} from "../../dist/discovery-sequence.js";
import {updateDiscoveryName} from "../../dist/discovery-knowledge.js";
import {getDiscoveryGenerationHints,getReconciledDiscoveryHints} from "../../dist/discovery-generation.js";
import {makeExecutionTransition,retainApprovedTransitions} from "../../dist/execution-transition-memory.js";
import {makeExecutionApproval} from "../../dist/execution-approval.js";
const approved=()=>makeExecutionApproval("8f22b9ae-9d52-4bca-8293-8b9bc87025df",{status:"passed",steps:[{id:"click",status:"passed"}]},"click");

const hash=v=>createHash("sha256").update(v).digest("hex");
const origin="https://example.test",entry=origin+"/",next=origin+"/details";
const now=new Date().toISOString();
function state(url,label,kind="button",extra={}){
 const pageFingerprint=hash(url),control={index:0,tag:kind,kind,visible:true,disabled:false,editable:false,nameFingerprint:hash(origin+"\0"+label)};
 return {schemaVersion:1,source:"guided-dom-observation",siteOrigin:origin,pageFingerprint,requestedPageFingerprint:pageFingerprint,
  stateFingerprint:hash(JSON.stringify([control])),status:"observed",observedAt:now,scannedNodes:10,controls:[control],...extra};
}
async function approve(root,r,name){
 await saveApplicationDiscovery(root,r);
 return updateDiscoveryName(root,entry,{stateId:r.pageFingerprint+"-guided-"+r.stateFingerprint,stateFingerprint:r.stateFingerprint,controlIndex:0,name,confirmed:true});
}
test("discovery retrieval requires approved, fresh, request-matched and attested evidence",async()=>{
 const root=await mkdtemp(join(tmpdir(),"discovery-generation-"));
 const before=state(entry,"Open details"),after=state(next,"Details ready","heading");
 const requirements="Click Open details. Verify Details ready is visible.";
 const get=async(text=requirements,url=entry)=>(await getDiscoveryGenerationHints(root,url,text)).map(JSON.parse);
 try{
  assert.deepEqual(await get(),[]);
  await approve(root,before,"Open details");await approve(root,after,"Details ready");
  let sequence=appendDiscoveryCapture(appendDiscoveryCapture(newDiscoverySequence(origin),before,1),after,2);
  await saveDiscoverySequence(root,sequence);
  assert.deepEqual((await get()).map(h=>h.control),["Open details"]);
  sequence=attestDiscoveryClick(sequence,before,1,2,"Open details");
  await saveDiscoverySequence(root,sequence);
  const hints=await get();
  assert.equal(hints.length,2);
  assert.deepEqual(hints[1],{control:"Details ready",observedKind:"heading",context:"historical subsequent state",previousControl:"Open details",previousInteraction:"tester-attested click",provenance:"tester-approved-name"});
  assert.deepEqual(await get("Verify Details ready. Click Open details."),[hints[0]]);
  assert.deepEqual(await get("Click Open detailsX."),[]);
  assert.deepEqual(await get(requirements,origin+"/unrelated"),[]);
  assert.deepEqual(await get(requirements,"https://elsewhere.test/"),[]);
  assert.ok(!JSON.stringify(hints).includes("/details"));
  await updateDiscoveryName(root,entry,{stateId:after.pageFingerprint+"-guided-"+after.stateFingerprint,stateFingerprint:after.stateFingerprint,controlIndex:0,name:null,confirmed:true});
  assert.equal((await get()).length,1);
 }finally{await rm(root,{recursive:true,force:true});}
});
test("discovery retrieval excludes stale, partial, ambiguous and conflicting control observations",async()=>{
 const root=await mkdtemp(join(tmpdir(),"discovery-exclusions-"));
 try{
  const old=state(entry,"Old action","button",{observedAt:new Date(Date.now()-31*86400000).toISOString()});
  const partial=state(entry,"Partial action","button",{status:"partial"});
  const ambiguous=state(entry,"Duplicate action");
  ambiguous.controls.push({...ambiguous.controls[0],index:1});
  ambiguous.stateFingerprint=hash(JSON.stringify(ambiguous.controls));
  await approve(root,old,"Old action");await approve(root,partial,"Partial action");await approve(root,ambiguous,"Duplicate action");
  await approve(root,state(entry,"Conflict action","button"),"Conflict action");
  await approve(root,state(entry,"Conflict action","link"),"Conflict action");
  assert.deepEqual(await getDiscoveryGenerationHints(root,entry,"Click Old action. Click Partial action. Click Duplicate action. Click Conflict action."),[]);
 }finally{await rm(root,{recursive:true,force:true});}
});

test("multi-state retrieval follows only consecutive attested edges within one demonstration",async()=>{
 const root=await mkdtemp(join(tmpdir(),"discovery-multi-state-"));
 const a=state(entry,"Open details"),b=state(next,"Open settings"),c=state(origin+"/settings","Apply changes"),d=state(origin+"/done","Changes saved","heading"),e=state(origin+"/receipt","Receipt ready","heading");
 const requirements="Click Open details. Click Open settings. Click Apply changes. Verify Changes saved is visible. Verify Receipt ready is visible.";
 const get=async(text=requirements)=>(await getDiscoveryGenerationHints(root,entry,text)).map(JSON.parse);
 try{
  for(const [r,name] of [[a,"Open details"],[b,"Open settings"],[c,"Apply changes"],[d,"Changes saved"],[e,"Receipt ready"]])await approve(root,r,name);
  const first=attestDiscoveryClick(appendDiscoveryCapture(appendDiscoveryCapture(newDiscoverySequence(origin),a,1),b,2),a,1,2,"Open details");
  const separate=attestDiscoveryClick(appendDiscoveryCapture(appendDiscoveryCapture(newDiscoverySequence(origin),b,1),c,2),b,1,2,"Open settings");
  await saveDiscoverySequence(root,first);await saveDiscoverySequence(root,separate);
  assert.deepEqual((await get()).map(h=>h.control),["Open details","Open settings"]);
  const unconfirmed=appendDiscoveryCapture(first,c,3);
  await saveDiscoverySequence(root,unconfirmed);
  assert.deepEqual((await get()).map(h=>h.control),["Open details","Open settings"]);
  const two=attestDiscoveryClick(unconfirmed,b,2,3,"Open settings");
  const three=attestDiscoveryClick(appendDiscoveryCapture(two,d,4),c,3,4,"Apply changes");
  await saveDiscoverySequence(root,three);
  const hints=await get();
  assert.deepEqual(hints.map(h=>h.control),["Open details","Open settings","Apply changes","Changes saved"]);
  assert.deepEqual(hints[2].precedingControls,["Open details"]);
  assert.deepEqual(hints[3].precedingControls,["Open details","Open settings"]);
  assert.equal(hints[3].previousControl,"Apply changes");
  assert.deepEqual((await get("Click Open settings. Click Open details. Click Apply changes. Verify Changes saved.")).map(h=>h.control),["Open details"]);
  assert.deepEqual((await get("Click Open details. Click Apply changes. Verify Changes saved.")).map(h=>h.control),["Open details"]);
  await updateDiscoveryName(root,entry,{stateId:b.pageFingerprint+"-guided-"+b.stateFingerprint,stateFingerprint:b.stateFingerprint,controlIndex:0,name:null,confirmed:true});
  assert.deepEqual((await get()).map(h=>h.control),["Open details"]);
 }finally{await rm(root,{recursive:true,force:true});}
});
test("multi-state retrieval never bridges an unobserved capture gap",async()=>{
 const root=await mkdtemp(join(tmpdir(),"discovery-gap-"));
 const a=state(entry,"Open details"),b=state(next,"Open settings"),c=state(origin+"/settings","Settings ready","heading");
 try{
  for(const [r,name] of [[a,"Open details"],[b,"Open settings"],[c,"Settings ready"]])await approve(root,r,name);
  const sequence=attestDiscoveryClick(appendDiscoveryCapture(appendDiscoveryCapture(newDiscoverySequence(origin),a,1),b,2),a,1,2,"Open details");
  await saveDiscoverySequence(root,appendDiscoveryCapture(sequence,c,4));
  const hints=(await getDiscoveryGenerationHints(root,entry,"Click Open details. Click Open settings. Verify Settings ready.")).map(JSON.parse);
  assert.deepEqual(hints.map(h=>h.control),["Open details","Open settings"]);
 }finally{await rm(root,{recursive:true,force:true});}
});

test("same-URL later-only states are not initial observations or independent roots",async()=>{
 const root=await mkdtemp(join(tmpdir(),"discovery-spa-"));
 const a=state(entry,"Open filters"),b=state(entry,"Apply filters"),c=state(entry,"Filters applied","heading");
 const get=async(text)=>(await getDiscoveryGenerationHints(root,entry,text)).map(JSON.parse);
 try{
  for(const [r,name] of [[a,"Open filters"],[b,"Apply filters"],[c,"Filters applied"]])await approve(root,r,name);
  const two=attestDiscoveryClick(appendDiscoveryCapture(appendDiscoveryCapture(newDiscoverySequence(origin),a,1),b,2),a,1,2,"Open filters");
  const three=attestDiscoveryClick(appendDiscoveryCapture(two,c,3),b,2,3,"Apply filters");
  await saveDiscoverySequence(root,three);
  assert.deepEqual(await get("Click Apply filters. Verify Filters applied."),[]);
  const hints=await get("Click Open filters. Click Apply filters. Verify Filters applied.");
  assert.deepEqual(hints.map(h=>[h.control,h.context]),[
   ["Open filters","historical entry state"],
   ["Apply filters","historical subsequent state"],
   ["Filters applied","historical subsequent state"]
  ]);
  assert.deepEqual(hints[2].precedingControls,["Open filters"]);
  // If a separate demonstration really begins in that state, it may
  // be considered historical entry evidence, not proof of a fresh session.
  await saveDiscoverySequence(root,attestDiscoveryClick(appendDiscoveryCapture(appendDiscoveryCapture(newDiscoverySequence(origin),b,1),c,2),b,1,2,"Apply filters"));
  assert.deepEqual((await get("Click Apply filters. Verify Filters applied.")).map(h=>h.control),["Apply filters","Filters applied"]);
 }finally{await rm(root,{recursive:true,force:true});}
});

test("unapproved contradictory observations suppress hints in the same context but not unrelated paths",async()=>{
 const root=await mkdtemp(join(tmpdir(),"discovery-conflict-"));
 const a=state(entry,"Open settings"),b=state(next,"Manage notifications","link");
 const different=state(origin+"/other","Manage notifications","button");
 const get=async()=>(await getDiscoveryGenerationHints(root,entry,"Click Open settings. Click Manage notifications.")).map(JSON.parse);
 const edge=to=>attestDiscoveryClick(appendDiscoveryCapture(appendDiscoveryCapture(newDiscoverySequence(origin),a,1),to,2),a,1,2,"Open settings");
 try{
  await approve(root,a,"Open settings");await approve(root,b,"Manage notifications");
  await saveDiscoverySequence(root,edge(b));
  assert.deepEqual((await get()).map(h=>h.control),["Open settings","Manage notifications"]);
  await saveApplicationDiscovery(root,different);
  assert.deepEqual((await get()).map(h=>h.control),["Open settings","Manage notifications"]);
  // The other observed state has the same requested name fingerprint,
  // but no approved plaintext name. It still contradicts the link role.
  await saveDiscoverySequence(root,edge(different));
  assert.deepEqual((await get()).map(h=>h.control),["Open settings"]);
 }finally{await rm(root,{recursive:true,force:true});}
});
test("entry hints fail closed on disabled or ambiguous unapproved observations",async()=>{
 const root=await mkdtemp(join(tmpdir(),"discovery-entry-conflict-"));
 try{
  const good=state(entry,"Continue setup");
  await approve(root,good,"Continue setup");
  const get=()=>getDiscoveryGenerationHints(root,entry,"Click Continue setup.");
  assert.equal((await get()).length,1);
  const ambiguous=state(entry,"Continue setup");
  ambiguous.controls.push({...ambiguous.controls[0],index:1});
  ambiguous.stateFingerprint=hash(JSON.stringify(ambiguous.controls));
  await saveApplicationDiscovery(root,ambiguous);
  assert.deepEqual(await get(),[]);
  const disabled=state(entry,"Open report");
  await approve(root,disabled,"Open report");
  disabled.controls[0].disabled=true;
  disabled.stateFingerprint=hash(JSON.stringify(disabled.controls));
  await saveApplicationDiscovery(root,disabled);
  assert.deepEqual(await getDiscoveryGenerationHints(root,entry,"Click Open report."),[]);
 }finally{await rm(root,{recursive:true,force:true});}
});

test("reconciliation preserves agreed provenance, adds execution-only evidence and withholds cross-source contradictions",async()=>{
 const root=await mkdtemp(join(tmpdir(),"reconciled-memory-"));
 const a=state(entry,"Open settings"),b=state(next,"Manage notifications","link");
 const requirements="Click Open settings. Click Manage notifications.";
 const get=async()=>{const result=await getReconciledDiscoveryHints(root,entry,requirements);return {hints:result.hints.map(JSON.parse),executionCount:result.executionCount};};
 const report={status:"passed",steps:[{status:"passed"}]};
 const record=async(after)=>{
  const transition=makeExecutionTransition({...a,source:"execution-dom-observation"},{...after,source:"execution-dom-observation"},origin,"Open settings");
  assert.ok(transition);
  await retainApprovedTransitions(root,entry,[transition],approved());
 };
 try{
  await record(b);
  let result=await get();
  assert.equal(result.executionCount,1);
  assert.equal(result.hints[0].observedKind,"link");
  await approve(root,a,"Open settings");await approve(root,b,"Manage notifications");
  const sequence=attestDiscoveryClick(appendDiscoveryCapture(appendDiscoveryCapture(newDiscoverySequence(origin),a,1),b,2),a,1,2,"Open settings");
  await saveDiscoverySequence(root,sequence);
  result=await get();
  assert.equal(result.executionCount,0);
  assert.deepEqual(result.hints.map(h=>[h.control,h.provenance]),[["Open settings","tester-approved-name"],["Manage notifications","tester-approved-name"]]);
  await record(state(next,"Manage notifications","button"));
  result=await get();
  assert.deepEqual(result.hints.map(h=>h.control),["Open settings"]);
 }finally{await rm(root,{recursive:true,force:true});}
});

test("execution hints cannot bypass a contradictory unapproved guided state",async()=>{
 const root=await mkdtemp(join(tmpdir(),"reconciled-guided-conflict-"));
 const a=state(entry,"Open settings"),b=state(next,"Manage notifications","link"),c=state(next,"Manage notifications","button");
 const requirements="Click Open settings. Click Manage notifications.";
 try{
  await approve(root,a,"Open settings");await approve(root,b,"Manage notifications");
  await saveApplicationDiscovery(root,c);
  const seq=to=>attestDiscoveryClick(appendDiscoveryCapture(appendDiscoveryCapture(newDiscoverySequence(origin),a,1),to,2),a,1,2,"Open settings");
  await saveDiscoverySequence(root,seq(b));await saveDiscoverySequence(root,seq(c));
  const transition=makeExecutionTransition({...a,source:"execution-dom-observation"},{...b,source:"execution-dom-observation"},origin,"Open settings");
  assert.ok(transition);
  await retainApprovedTransitions(root,entry,[transition],approved());
  const result=await getReconciledDiscoveryHints(root,entry,requirements);
  assert.equal(result.executionCount,0);
  assert.deepEqual(result.hints.map(JSON.parse).map(h=>h.control),["Open settings"]);
 }finally{await rm(root,{recursive:true,force:true});}
});

test("reconciliation withholds contradictory entry roles and dependent execution hints",async()=>{
 const root=await mkdtemp(join(tmpdir(),"reconciled-entry-conflict-"));
 const a=state(entry,"Open settings","button"),b=state(next,"Manage notifications","link");
 const requirements="Click Open settings. Click Manage notifications.";
 try{
  const transition=makeExecutionTransition({...a,source:"execution-dom-observation"},{...b,source:"execution-dom-observation"},origin,"Open settings");
  assert.ok(transition);
  await retainApprovedTransitions(root,entry,[transition],approved());
  const get=async()=>{const r=await getReconciledDiscoveryHints(root,entry,requirements);return r.hints.map(JSON.parse).map(h=>h.control);};
  assert.deepEqual(await get(),["Manage notifications"]);
  await approve(root,a,"Open settings");
  assert.deepEqual(await get(),["Open settings","Manage notifications"]);
  await saveApplicationDiscovery(root,state(entry,"Open settings","link"));
  assert.deepEqual(await get(),[]);
 }finally{await rm(root,{recursive:true,force:true});}
});
