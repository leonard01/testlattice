import test from "node:test";
import assert from "node:assert/strict";
import {normaliseMixedLocators} from "../../dist/locator-normalisation.js";
import {parseTestDefinition} from "../../dist/schema.js";
const scope={role:"listitem",text:"Review report"};
const action={kind:"click",target:{by:"role",role:"button",name:"Delete"},within:scope};
const draft=a=>({schemaVersion:1,id:"scope-recovery",title:"Scope recovery",version:1,steps:[
 {id:"open",description:"Open",action:{kind:"navigate",url:"/"}},
 {id:"delete",description:"Delete Review report",action:a},
 {id:"verify",description:"Verify status",action:{kind:"assert-text",target:{by:"role",role:"status"},expected:"0 tasks, 0 completed",provenance:"requirements"}}
]});
test("recover misplaced scope without weakening target or modifying original draft",()=>{
 const raw=draft(action);
 assert.throws(()=>parseTestDefinition(raw));
 const recovered=normaliseMixedLocators(raw);
 const parsed=parseTestDefinition(recovered.value);
 assert.deepEqual(parsed.steps[1].action,{kind:"click",target:{...action.target,within:scope}});
 assert.deepEqual(recovered.repairs,["misplaced-role-scope:steps[1].action.within"]);
 assert.deepEqual(raw.steps[1].action,action);
});
test("conflicting, malformed and unsupported scopes remain invalid",()=>{
 for(const a of [
 {...action,target:{...action.target,within:{role:"listitem",text:"Other"}}},
 {...action,within:{...scope,unknown:true}},
 {...action,within:{role:"button",text:"Review report"}},
 {...action,within:{role:"listitem",text:" "}},
 {...action,target:{by:"label",value:"Delete"}},
 {...action,kind:"assert-count",expected:1,provenance:"requirements"}
 ]){
 const raw=draft(a);const result=normaliseMixedLocators(raw);
 assert.deepEqual(result.repairs,[]);
 assert.throws(()=>parseTestDefinition(result.value));
 }
});
test("scope recovery does not strip unrelated action properties",()=>{
 const result=normaliseMixedLocators(draft({...action,unknown:true}));
 assert.throws(()=>parseTestDefinition(result.value));
});
