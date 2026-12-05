import test from "node:test";
import assert from "node:assert/strict";
import {decodeEmbeddedCoverage,proposedCoverage,mappedActionKindProblem} from "../../dist/requirement-preservation.js";
import {parseTestDefinition} from "../../dist/schema.js";

const instructions="Add a task called Alpha. Verify Alpha is visible.";
const fixture=()=>({schemaVersion:1,id:"recovery",title:"Recovery",version:1,steps:[
  {id:"open",description:"Open",action:{kind:"navigate",url:"/"},requirementIds:[]},
  {id:"fill",description:"Fill",action:{kind:"fill",target:{by:"label",value:"Task"},value:"Alpha"},requirementIds:["R1"]},
  {id:"add",description:"Add",action:{kind:"click",target:{by:"role",role:"button",name:"Add"}},requirementIds:["R1"]},
  {id:"verify",description:"Verify",action:{kind:"assert-visible",target:{by:"text",value:"Alpha"},provenance:"requirements"},requirementIds:["R2"],requirementNotes:[{id:"R2",issue:"Target not yet visible",availability:"later-state"}]}
]});
test("step-local notes from the observed wire format become review metadata without changing steps",()=>{
 const raw=fixture();
 const result=decodeEmbeddedCoverage(raw,instructions);
 const definition=parseTestDefinition(result.candidate);
 assert.deepEqual(definition.steps.map(s=>s.action),raw.steps.map(s=>s.action));
 assert.equal(definition.steps.length,raw.steps.length);
 assert.equal(result.proposal.entries[1].issue,"Target not yet visible");
 assert.equal(result.proposal.entries[1].availability,"later-state");
 assert.deepEqual(result.proposal.entries[1].stepIds,["verify"]);
 assert.ok(raw.steps[3].requirementNotes);
});
test("duplicate conflicting or malformed notes remain uncertain, never silently approved",()=>{
 for(const notes of [[{id:"R2",availability:"identified"}],{id:"R2",availability:"identified"},[{id:"R999",availability:"identified"}]]){
  const raw=fixture();raw.requirementNotes=notes;
  const result=decodeEmbeddedCoverage(raw,instructions);
  const definition=parseTestDefinition(result.candidate);
  assert.ok(result.proposal.entries.every(e=>e.issue&&e.availability==="uncertain"));
  const review=proposedCoverage(instructions,definition,result.proposal,false);
  assert.ok(review.entries.every(e=>!e.confirmed));
 }
});
test("unknown action and step properties remain strictly invalid",()=>{
 for(const field of ["step","action"]){
  const raw=fixture();
  if(field==="step")raw.steps[3].unexpected=true;
  else raw.steps[3].action.requirementNotes=[];
  assert.throws(()=>parseTestDefinition(decodeEmbeddedCoverage(raw,instructions).candidate));
 }
});

test("root requirementIds are not executable metadata and cannot establish step coverage",()=>{
 for(const ids of [["R1","R2"],["R999"],"R1",null]){
  const raw=fixture();raw.requirementIds=ids;
  const decoded=decodeEmbeddedCoverage(raw,instructions);
  assert.ok(!Object.hasOwn(decoded.candidate,"requirementIds"));
  const definition=parseTestDefinition(decoded.candidate);
  assert.deepEqual(definition.steps.map(s=>s.action),raw.steps.map(s=>s.action));
  assert.ok(decoded.proposal.entries.every(e=>e.availability==="uncertain"&&e.issue.includes("test root")));
  const review=proposedCoverage(instructions,definition,decoded.proposal,false);
  assert.ok(review.entries.every(e=>!e.confirmed&&e.issue));
  assert.deepEqual(review.entries[1].stepIds,["verify"]);
 }
});
test("root-only IDs never create step mappings or remove unrelated unexpected fields",()=>{
 const raw=fixture();
 raw.requirementIds=["R1","R2"];
 for(const step of raw.steps){delete step.requirementIds;delete step.requirementNotes;}
 const decoded=decodeEmbeddedCoverage(raw,instructions);
 assert.ok(decoded.proposal.entries.every(e=>e.stepIds.length===0&&e.availability==="uncertain"));
 assert.ok(proposedCoverage(instructions,parseTestDefinition(decoded.candidate),decoded.proposal,false).entries.every(e=>!e.confirmed));
 raw.unexpected=true;
 assert.throws(()=>parseTestDefinition(decodeEmbeddedCoverage(raw,instructions).candidate));
});

test("clear verification and interaction mappings cannot substitute for one another",()=>{
 for(const instruction of ["Verify Alpha is visible.","Assert the count equals one.","Check that Alpha exists.","Confirm that Alpha is visible."]){
  assert.match(mappedActionKindProblem(instruction,["click"]),/do not include an assertion/);
  assert.equal(mappedActionKindProblem(instruction,["assert-visible"]),undefined);
 }
 for(const instruction of ["Delete Alpha.","Remove Alpha.","Mark Alpha complete.","Uncheck Subscribe.","Press Enter."]){
  assert.match(mappedActionKindProblem(instruction,["assert-visible","navigate"]),/do not include an interaction/);
  assert.equal(mappedActionKindProblem(instruction,["click","assert-visible"]),undefined);
 }
 for(const instruction of ["Check Subscribe.","Navigate to the application.","Delete the instruction.","Remove the step.","Do not click Delete."]){
  assert.equal(mappedActionKindProblem(instruction,["assert-visible"]),undefined);
 }
 assert.equal(mappedActionKindProblem("Verify Alpha is visible.",[]),undefined);
});
test("a mapped verification step cannot establish an omitted delete interaction",()=>{
 const raw=fixture(),instructions="Add a task called Alpha. Verify Alpha is visible. Delete Alpha.";
 raw.steps[3].requirementIds=["R2","R3"];
 const decoded=decodeEmbeddedCoverage(raw,instructions);
 const definition=parseTestDefinition(decoded.candidate);
 const review=proposedCoverage(instructions,definition,decoded.proposal,false);
 const deletion=review.entries.find(e=>e.id==="R3");
 assert.match(deletion.issue,/do not include an interaction/);
 assert.equal(deletion.availability,"uncertain");
 assert.equal(deletion.confirmed,false);
 assert.deepEqual(deletion.stepIds,["verify"]);
 assert.deepEqual(definition.steps.map(s=>s.action),raw.steps.map(s=>s.action));
});
