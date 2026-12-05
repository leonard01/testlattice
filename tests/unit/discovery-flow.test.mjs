import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { discoveryAccountSchema, discoveryFlowDraftSchema, discoveryFlowReviewProblems } from "../../dist/discovery-flow.js";
const scope={origin:"https://example.test",environmentId:randomUUID()};
const account={schemaVersion:1,id:randomUUID(),...scope,name:"Test account",role:"standard",credentialRevision:1};
const target=name=>({strategy:"label",name});
const step=(kind,rest)=>({id:randomUUID(),kind,...rest});
const flow={schemaVersion:1,id:randomUUID(),...scope,revision:1,name:"Login",kind:"authentication",entryPath:"/login",defaultAccountId:account.id,steps:[
 step("fill-credential",{target:target("Email"),field:"username"}),
 step("fill-credential",{target:target("Password"),field:"password"}),
 step("click",{target:{strategy:"role",role:"button",name:"Sign in"}}),
 step("assert-visible",{target:{strategy:"role",role:"heading",name:"Dashboard"}})
]};
test("one reusable flow accepts multiple same-scope account profiles",()=>{
 assert.deepEqual(discoveryFlowReviewProblems(flow,account),[]);
 assert.deepEqual(discoveryFlowReviewProblems(flow,{...account,id:randomUUID(),role:"administrator"}),[]);
 assert.equal(discoveryFlowDraftSchema.parse(flow).defaultAccountId,account.id);
});
test("reject raw credential properties and unsupported action fields",()=>{
 assert.equal(discoveryAccountSchema.safeParse({...account,password:"synthetic-secret"}).success,false);
 assert.equal(discoveryFlowDraftSchema.safeParse({...flow,steps:[{...flow.steps[0],value:"synthetic-secret"}]}).success,false);
});
test("reject cross-origin paths and noncanonical origin",()=>{
 for(const entryPath of ["//other.test/login","https://other.test/login","/\\other.test/login","/login?secret=x","/login#token"])assert.equal(discoveryFlowDraftSchema.safeParse({...flow,entryPath}).success,false,entryPath);
 assert.equal(discoveryAccountSchema.safeParse({...account,origin:"https://example.test/login"}).success,false);
});
test("incomplete drafts save but cannot pass review; outcome required",()=>{
 const incomplete={...flow,steps:[]};
 assert.equal(discoveryFlowDraftSchema.safeParse(incomplete).success,true);
 assert.ok(discoveryFlowReviewProblems(incomplete,account).length>=2);
 assert.ok(discoveryFlowReviewProblems({...flow,steps:flow.steps.slice(0,-1)},account).length);
});
test("reject duplicate steps, missing account and wrong scope",()=>{
 assert.equal(discoveryFlowDraftSchema.safeParse({...flow,steps:[flow.steps[0],flow.steps[0]]}).success,false);
 assert.ok(discoveryFlowReviewProblems(flow).includes("Select an account"));
 for(const other of [{...account,origin:"https://other.test"},{...account,environmentId:randomUUID()}])assert.ok(discoveryFlowReviewProblems(flow,other).includes("Account belongs to a different application or environment"));
});
