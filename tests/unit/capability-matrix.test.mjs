import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {testStepSchema} from "../../dist/schema.js";
const matrix=JSON.parse(readFileSync(new URL("../capabilities/matrix.json",import.meta.url),"utf8"));
const makeTarget=by=>by==="role"?{by,role:"button",name:"Save"}:by==="intent"?{by,value:"Save",role:"button"}:{by,value:"example"};
const makeAction=(kind,target)=>({kind,...(target===undefined?{}:{target}),
 ...(["navigate"].includes(kind)?{url:"/"}:{}),
 ...(["fill","select-option"].includes(kind)?{value:"example"}:{}),
 ...(kind==="press"?{key:"Enter"}:{}),
 ...(kind==="assert-text"?{expected:"Example",match:"exact"}:{}),
 ...(kind==="assert-count"?{expected:1}:{}),
 ...(kind==="assert-url"?{expected:"/"}:{}),
 ...(kind.startsWith("assert-")?{provenance:"requirements"}:{})});
const valid=action=>testStepSchema.safeParse({id:"s1",description:"Capability test",action}).success;
test("exhaustive action/locator matrix: 120 cells, 90 accepted and 30 rejected",()=>{
 let accepted=0,rejected=0,modelFacing=0;
 for(const action of matrix.actions)for(const locator of [...matrix.locators,{id:"none",model:true}]){
 const expected=action.target==="none"?locator.id==="none":locator.id!=="none"&&(action.target==="any"||locator.id!=="intent");
 assert.equal(valid(makeAction(action.id,locator.id==="none"?undefined:makeTarget(locator.id))),expected,action.id+"/"+locator.id);
 if(expected){accepted++;if(locator.model)modelFacing++;}else rejected++;
 }
 assert.deepEqual({accepted,rejected,modelFacing},{accepted:90,rejected:30,modelFacing:50});
});
test("all role modifiers and their subsets across all roles",()=>{
 for(const role of matrix.roles)for(let bits=0;bits<16;bits++){
 const modifiers={...(bits&1?{name:"Save"}:{}),...(bits&2?{hasText:"Item"}:{}),...(bits&4?{within:{role:"listitem",text:"Item"}}:{}),...(bits&8?{nth:1}:{})};
 const target={by:"role",role,...modifiers};
 for(const action of matrix.actions.filter(a=>a.target!=="none")){
 assert.equal(valid(makeAction(action.id,target)),action.target!=="count"||!(bits&14),action.id+"/"+role+"/"+bits);
 }
 }
});
test("all scope roles, intent policies, keyboard keys, match modes and provenance",()=>{
 for(const role of matrix.scopeRoles)assert.ok(valid(makeAction("click",{by:"role",role:"button",within:{role,text:"Item"}})));
 for(const role of matrix.roles)for(const rolePolicy of matrix.intentPolicies)assert.ok(valid(makeAction("click",{by:"intent",value:"Save",role,rolePolicy})));
 for(const key of matrix.keys)assert.ok(valid({...makeAction("press",makeTarget("label")),key}));
 for(const match of matrix.textMatches)for(const provenance of matrix.provenance)assert.ok(valid({...makeAction("assert-text",makeTarget("text")),match,provenance}));
});
test("reject invalid boundaries and foreign fields rather than silently broaden",()=>{
 for(const nth of [-1,250,0.5,"1"])assert.equal(valid(makeAction("click",{by:"role",role:"button",nth})),false);
 for(const nth of [0,249])assert.ok(valid(makeAction("click",{by:"role",role:"button",nth})));
 for(const expected of [-1,100001,0.5])assert.equal(valid({...makeAction("assert-count",makeTarget("text")),expected}),false);
 for(const expected of [0,100000])assert.ok(valid({...makeAction("assert-count",makeTarget("text")),expected}));
 for(const target of [{by:"role",role:"link"},{by:"role",role:"button",within:{role:"button",text:"X"}},{by:"label",value:"Save",within:{role:"row",text:"X"}},{by:"intent",value:"Save",rolePolicy:"guess"},{by:"unknown",value:"x"}])assert.equal(valid(makeAction("click",target)),false);
 assert.equal(valid({...makeAction("press",makeTarget("label")),key:"F1"}),false);
 assert.equal(valid({...makeAction("assert-text",makeTarget("text")),match:"regex"}),false);
});
