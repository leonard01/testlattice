import test from "node:test";
import assert from "node:assert/strict";
import {recoverMissingAssertionProvenance} from "../../dist/assertion-provenance-recovery.js";
import {parseTestDefinition} from "../../dist/schema.js";
const fixture=action=>({schemaVersion:1,id:"draft",title:"Draft",version:1,steps:[
 {id:"open",description:"Open",action:{kind:"navigate",url:"/"}},
 {id:"verify",description:"Verify",action}
]});
const assertions=[
 {kind:"assert-visible",target:{by:"text",value:"Alpha"}},
 {kind:"assert-text",target:{by:"role",role:"status"},expected:"Exact: value",match:"contains"},
 {kind:"assert-count",target:{by:"role",role:"button",name:"Save"},expected:0},
 {kind:"assert-url",expected:"/next?view=details#summary"}
];
test("missing assertion metadata is conservatively inferred without changing the assertion",()=>{
 for(const action of assertions){
  const raw=fixture(action);
  assert.throws(()=>parseTestDefinition(raw));
  const recovered=recoverMissingAssertionProvenance(raw);
  assert.deepEqual(recovered.repairs,["missing-assertion-provenance-inferred:steps[1].action"]);
  assert.deepEqual(parseTestDefinition(recovered.value).steps[1].action,{...action,provenance:"inferred"});
  assert.equal(Object.hasOwn(raw.steps[1].action,"provenance"),false);
 }
});
test("existing, invalid and human-confirmed provenance are never overwritten",()=>{
 for(const provenance of ["requirements","inferred","human-confirmed","invalid",null]){
  const raw=fixture({...assertions[0],provenance});
  const recovered=recoverMissingAssertionProvenance(raw);
  assert.equal(recovered.value,raw);
  assert.deepEqual(recovered.repairs,[]);
  if(provenance===null||provenance==="invalid")assert.throws(()=>parseTestDefinition(recovered.value));
 }
});
test("missing provenance recovery never weakens other validation rules",()=>{
 for(const action of [
  {kind:"assert-text",target:{by:"text",value:"Alpha"}},
  {kind:"assert-count",target:{by:"intent",value:"Alpha"},expected:0},
  {kind:"assert-visible",target:{by:"text",value:"Alpha"},unexpected:true},
  {kind:"assert-url",expected:17}
 ])assert.throws(()=>parseTestDefinition(recoverMissingAssertionProvenance(fixture(action)).value));
 const raw=fixture({kind:"click",target:{by:"text",value:"Alpha"}});
 assert.equal(recoverMissingAssertionProvenance(raw).value,raw);
 assert.throws(()=>parseTestDefinition(raw));
});
