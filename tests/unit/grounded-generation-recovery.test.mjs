import test from "node:test";
import assert from "node:assert/strict";
import {recoverGroundedGeneration} from "../../dist/grounded-generation-recovery.js";
import {parseTestDefinition} from "../../dist/schema.js";
const base={url:"http://127.0.0.1:3200/",title:"Synthetic",headings:[],statusText:[],sampleText:["Order confirmed successfully"],controls:[{kind:"link",name:"Open details page",visibleText:"Open details page"}]};
const link={by:"role",role:"link",name:"Open details page"};
const nav={id:"open",description:"Open",action:{kind:"navigate",url:base.url}};
const assertion={id:"verify",description:"Verify",action:{kind:"assert-url",expected:"/next?view=details#summary",provenance:"requirements"}};
const draft=target=>({schemaVersion:1,id:"draft",title:"Draft",version:1,steps:[nav,{id:"click",description:"Click",action:{kind:"click",target}},assertion]});
const instructions="Click Open details page. Verify the URL ends up at /next?view=details#summary.";
test("grounded role-neutral link click recovers the observed exact visible text",()=>{
 const raw=draft(link); assert.throws(()=>parseTestDefinition(raw));
 const result=recoverGroundedGeneration(raw,instructions,base);
 assert.deepEqual(result.repairs,["grounded-link-text:steps[1].action.target"]);
 assert.deepEqual(parseTestDefinition(result.value).steps[1].action.target,{by:"text",value:"Open details page"});
 assert.deepEqual(raw.steps[1].action.target,link);
 assert.deepEqual(result.value.steps[2],assertion);
});
test("link recovery preserves explicit role, scope, ambiguous and non-visible targets",()=>{
 for(const [target,req,snapshot] of [
  [link,"Click the link Open details page.",base],
  [{...link,nth:0},instructions,base],
  [{...link,within:{role:"listitem",text:"Item"}},instructions,base],
  [link,instructions,{...base,controls:[...base.controls,{kind:"button",name:link.name}]}],
  [link,instructions,{...base,controls:[{...base.controls[0],visibleText:"Different"}]}],
  [link,instructions,{...base,controls:[{...base.controls[0],hidden:true}]}],
  [link,instructions,{...base,sampleText:[link.name]}]
 ]){const raw=draft(target);assert.equal(recoverGroundedGeneration(raw,req,snapshot).value,raw);}
});
const subject="Order confirmed successfully",expected="Order confirmed";
const containsInstruction="Verify Order confirmed successfully contains the text Order confirmed.";
const containsDraft=target=>({...draft(link),steps:[nav,{id:"verify",description:"Verify",action:{kind:"assert-text",target,expected:subject,provenance:"requirements"}}]});
test("explicit single contains assertion recovers literal substring and exact subject",()=>{
 const raw=containsDraft({by:"role",role:"status"});
 const result=recoverGroundedGeneration(raw,containsInstruction,base);
 assert.deepEqual(result.repairs,["explicit-contains-comparison:steps[1].action"]);
 assert.deepEqual(parseTestDefinition(result.value).steps[1].action,{kind:"assert-text",target:{by:"text",value:subject},expected,match:"contains",provenance:"requirements"});
 assert.equal(raw.steps[1].action.expected,subject);
});
test("contains recovery rejects unrelated targets, compound instructions and ungrounded subjects",()=>{
 for(const [target,req,snapshot] of [
  [{by:"role",role:"status",name:"Other"},containsInstruction,base],
  [{by:"role",role:"status"},containsInstruction+" Click Delete.",base],
  [{by:"role",role:"status"},containsInstruction,{...base,sampleText:[]}],
  [{by:"role",role:"status"}, "Verify Order confirmed successfully equals Order confirmed.",base]
 ]){const raw=containsDraft(target);assert.equal(recoverGroundedGeneration(raw,req,snapshot).value,raw);}
});

const statusSnapshot={...base,controls:[...base.controls,{kind:"status",name:"Save result",currentText:"Not saved"},{kind:"status",name:"",currentText:"No scoped action"}],sampleText:[...base.sampleText,"Reference text"]};
const statusDraft=action=>({...draft(link),steps:[nav,{id:"click",description:"Click",action:{kind:"click",target:{by:"role",role:"button",name:"Save record"}}},{id:"verify",description:"Verify",action}]});
test("explicit named status assertion acquires stable subject without altering expectation",()=>{
 const action={kind:"assert-text",target:{by:"role",role:"status"},expected:"Saved",provenance:"requirements"};
 const raw=statusDraft(action);
 const result=recoverGroundedGeneration(raw,"Click the Save record button. Verify the text of Save result equals Saved.",statusSnapshot);
 assert.deepEqual(result.repairs,["explicit-status-subject:steps[2].action.target"]);
 assert.deepEqual(parseTestDefinition(result.value).steps[2].action,{...action,target:{by:"role",role:"status",name:"Save result"}});
 assert.deepEqual(raw.steps[2].action,action);
});
test("visibility of explicit plain text cannot be satisfied by an unrelated status",()=>{
 const action={kind:"assert-visible",target:{by:"role",role:"status"},provenance:"requirements"};
 const raw=statusDraft(action);
 const result=recoverGroundedGeneration(raw,"Click the button with accessible name Publish record. Verify Reference text is visible.",statusSnapshot);
 assert.deepEqual(result.repairs,["explicit-visible-text-subject:steps[2].action.target"]);
 assert.deepEqual(parseTestDefinition(result.value).steps[2].action,{...action,target:{by:"text",value:"Reference text"}});
});
test("assertion subject recovery rejects conflicting, ambiguous and changed-page evidence",()=>{
 const instruction="Click the Save record button. Verify the text of Save result equals Saved.";
 const action={kind:"assert-text",target:{by:"role",role:"status"},expected:"Saved",provenance:"requirements"};
 for(const [candidate,req,snapshot] of [
  [statusDraft({...action,target:{...action.target,name:"Other"}}),instruction,statusSnapshot],
  [statusDraft({...action,expected:"Not saved"}),instruction,statusSnapshot],
  [statusDraft(action),instruction,{...statusSnapshot,controls:[...statusSnapshot.controls,{kind:"status",name:"Save result"}]}],
  [statusDraft(action),instruction+" Verify the URL is /next.",statusSnapshot],
  [statusDraft(action),instruction,{...statusSnapshot,controls:[]}],
  [{...statusDraft(action),steps:[...statusDraft(action).steps.slice(0,2),{id:"second-nav",description:"Navigate",action:{kind:"navigate",url:"/next"}},statusDraft(action).steps[2]]},instruction,statusSnapshot]
 ])assert.equal(recoverGroundedGeneration(candidate,req,snapshot).value,candidate);
});

test("observed schema-valid link label is recovered without changing navigation assertion",()=>{
 const target={by:"label",value:"Open details page"};
 const raw=draft(target);
 const result=recoverGroundedGeneration(raw,instructions,base);
 assert.deepEqual(result.repairs,["grounded-link-text:steps[1].action.target"]);
 assert.deepEqual(parseTestDefinition(result.value).steps[1].action.target,{by:"text",value:"Open details page"});
 assert.deepEqual(raw.steps[1].action.target,target);
 assert.deepEqual(result.value.steps[2],assertion);
 for(const snapshot of [
  {...base,controls:[{kind:"textbox",name:target.value,label:target.value}]},
  {...base,controls:[...base.controls,{kind:"textbox",name:target.value,label:target.value}]},
  {...base,controls:[{...base.controls[0],disabled:true}]}
 ])assert.equal(recoverGroundedGeneration(raw,instructions,snapshot).value,raw);
});
test("observed correct contains expectation with generic status acquires the explicit text subject",()=>{
 const raw=containsDraft({by:"role",role:"status"});
 raw.steps[1].action.expected=expected;raw.steps[1].action.match="contains";
 const result=recoverGroundedGeneration(raw,containsInstruction,base);
 assert.deepEqual(result.repairs,["explicit-contains-comparison:steps[1].action"]);
 assert.deepEqual(parseTestDefinition(result.value).steps[1].action,{kind:"assert-text",target:{by:"text",value:subject},expected,match:"contains",provenance:"requirements"});
 assert.deepEqual(raw.steps[1].action.target,{by:"role",role:"status"});
 const alreadyCorrect=result.value;
 assert.equal(recoverGroundedGeneration(alreadyCorrect,containsInstruction,base).value,alreadyCorrect);
 for(const target of [{by:"role",role:"status",name:"Other"},{by:"role",role:"status",nth:0}]){
  const conflicting={...raw,steps:[nav,{...raw.steps[1],action:{...raw.steps[1].action,target}}]};
  assert.equal(recoverGroundedGeneration(conflicting,containsInstruction,base).value,conflicting);
 }
 assert.equal(recoverGroundedGeneration(raw,containsInstruction,{...base,sampleText:[]}).value,raw);
});

test("explicit submit click with incorrect label uses uniquely grounded accessible button name",()=>{
 const target={by:"label",value:"Submit"};
 const snap={...base,controls:[{kind:"button",name:"Submit"},{kind:"textbox",name:"Full name",label:"Full name"}]};
 const raw=draft(target);
 const req="Click Submit. Verify the URL ends up at /next?view=details#summary.";
 const result=recoverGroundedGeneration(raw,req,snap);
 assert.deepEqual(result.repairs,["grounded-button-name:steps[1].action.target"]);
 assert.deepEqual(parseTestDefinition(result.value).steps[1].action.target,{by:"role",role:"button",name:"Submit"});
 assert.deepEqual(raw.steps[1].action.target,target);
 assert.deepEqual(result.value.steps[2],assertion);
 for(const candidate of [
  {...snap,controls:[...snap.controls,{kind:"button",name:"Submit"}]},
  {...snap,controls:[...snap.controls,{kind:"textbox",name:"Other",label:"Submit"}]},
  {...snap,controls:[{kind:"button",name:"Submit",disabled:true}]},
  {...snap,controls:[{kind:"button",name:"Submit",hidden:true}]}
 ])assert.equal(recoverGroundedGeneration(raw,req,candidate).value,raw);
 assert.equal(recoverGroundedGeneration(raw,"Click the field labelled Submit.",snap).value,raw);
 const changed={...raw,steps:[nav,{id:"other",description:"Other",action:{kind:"click",target:{by:"text",value:"Open form"}}},...raw.steps.slice(1)]};
 assert.equal(recoverGroundedGeneration(changed,req,snap).value,changed);
});
