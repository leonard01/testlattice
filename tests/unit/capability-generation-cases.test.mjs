import test from "node:test";
import assert from "node:assert/strict";
import {capabilityCases,checkCapabilityDraft,auditCapabilityIdentity} from "../../scripts/capability-generation-cases.mjs";
const base="http://127.0.0.1:3200/";
const draft=(...actions)=>({steps:actions.map(action=>({action}))});
test("capability catalogue contains uniquely identified, independently specified cases",()=>{
 assert.equal(capabilityCases.length,18);
 assert.equal(new Set(capabilityCases.map(c=>c.id)).size,18);
 assert.ok(capabilityCases.every(c=>c.instructions&&c.expected.length&&c.coverage.length&&c.mode==="local"));
});
test("scope oracle detects missing or wrong scope even with correct expected text",()=>{
 const c=capabilityCases.find(c=>c.id==="C09");
 const assertion={kind:"assert-text",expected:"Project Beta: Archive"};
 const click={kind:"click",target:{by:"role",role:"button",name:"Archive",within:{role:"listitem",text:"Project Beta"}}};
 assert.ok(checkCapabilityDraft(draft(click,assertion),c.expected,base).passed);
 assert.equal(checkCapabilityDraft(draft({...click,target:{...click.target,within:{role:"listitem",text:"Project Alpha"}}},assertion),c.expected,base).passed,false);
 assert.equal(checkCapabilityDraft(draft(assertion,click),c.expected,base).passed,false);
});
test("exact comparison and ordinal expectations cannot be weakened",()=>{
 const c=capabilityCases.find(c=>c.id==="C13");
 const click={kind:"click",target:{by:"role",role:"button",name:"Duplicate action",nth:1}};
 const assertion={kind:"assert-text",expected:"Action 2",match:"exact"};
 assert.ok(checkCapabilityDraft(draft(click,assertion),c.expected,base).passed);
 assert.equal(checkCapabilityDraft(draft(click,{...assertion,match:"contains"}),c.expected,base).passed,false);
 assert.equal(checkCapabilityDraft(draft({...click,target:{...click.target,nth:0}},assertion),c.expected,base).passed,false);
});
test("URL expectations preserve origin, path, query and fragment",()=>{
 const c=capabilityCases.find(c=>c.id==="C17");
 const check=expected=>checkCapabilityDraft(draft({kind:"click"},{kind:"assert-url",expected},{kind:"assert-visible"}),c.expected,base).passed;
 assert.ok(check("/next?view=details#summary"));
 assert.ok(check(base+"next?view=details#summary"));
 assert.equal(check("https://example.com/next?view=details#summary"),false);
 assert.equal(check("/next?view=details"),false);
});

test("identity audit catches wrong named targets despite passing action/value checks",()=>{
 const c=capabilityCases.find(c=>c.id==="C02");
 const fill={kind:"fill",target:{by:"label",value:"Full name"},value:"Test person"};
 const visible={kind:"assert-visible",target:{by:"role",role:"button",name:"Submit details"}};
 assert.ok(auditCapabilityIdentity(c.id,draft(fill,visible)).passed);
 const wrong={...fill,target:{by:"label",value:"Notes"}};
 assert.ok(checkCapabilityDraft(draft(wrong,visible),c.expected,base).passed);
 assert.equal(auditCapabilityIdentity(c.id,draft(wrong,visible)).passed,false);
});
test("identity audit verifies actual native option value and accepts radio click",()=>{
 const radio={kind:"click",target:{by:"role",role:"radio",name:"Express delivery"}};
 const select={kind:"select-option",target:{by:"label",value:"Region"},value:"north"};
 const visible={kind:"assert-visible",target:{by:"role",role:"button",name:"Submit details"}};
 assert.ok(auditCapabilityIdentity("C07",draft(radio,select,visible)).passed);
 assert.equal(auditCapabilityIdentity("C07",draft(radio,{...select,value:"North"},visible)).passed,false);
 assert.equal(auditCapabilityIdentity("C07",draft({...radio,target:{by:"role",role:"button",name:"Express delivery"}},select,visible)).passed,false);
});
test("identity audit does not treat a generic status assertion as specific visible text",()=>{
 const fill={kind:"fill",target:{by:"placeholder",value:"Search records"},value:"Notebook"};
 assert.equal(auditCapabilityIdentity("C03",draft(fill,{kind:"assert-visible",target:{by:"role",role:"status"}})).passed,false);
 assert.ok(auditCapabilityIdentity("C03",draft(fill,{kind:"assert-visible",target:{by:"text",value:"Reference text"}})).passed);
});

test("C18 identity audit preserves the named task, scoped deletion and workflow order",()=>{
 const fill={kind:"fill",target:{by:"label",value:"Task name"},value:"Review report"};
 const add={kind:"click",target:{by:"role",role:"button",name:"Add task"}};
 const complete={kind:"check",target:{by:"role",role:"checkbox",name:"Complete Review report"}};
 const status=expected=>({kind:"assert-text",target:{by:"role",role:"status"},expected,match:"exact"});
 const verify=status("1 task, 1 completed"), empty=status("0 tasks, 0 completed");
 const remove={kind:"click",target:{by:"role",role:"button",name:"Delete task",within:{role:"listitem",text:"Review report"}}};
 const check=(...actions)=>auditCapabilityIdentity("C18",draft(...actions)).passed;
 assert.equal(check(fill,add,complete,verify,remove,empty),true);
 assert.equal(check({...fill,value:"Different task"},add,complete,verify,remove,empty),false);
 assert.equal(check(fill,add,complete,verify,{...remove,target:{by:"role",role:"button",name:"Delete task"}},empty),false);
 assert.equal(check(fill,add,complete,verify,{...remove,target:{...remove.target,within:{role:"listitem",text:"Other task"}}},empty),false);
 assert.equal(check(fill,add,complete,remove,verify,empty),false);
 assert.equal(check(fill,add,complete,verify,remove,{...empty,match:"contains"}),false);
 assert.equal(check(fill,add,complete,verify,remove),false);
 assert.equal(check(fill,add,{...complete,target:{...complete.target,name:"Complete Other task"}},verify,remove,empty),false);
});

test("C07 structural and identity checks accept the observed label click on a radio, not other controls",()=>{
 const c=capabilityCases.find(c=>c.id==="C07");
 const radio={kind:"click",target:{by:"label",value:"Express delivery"}};
 const select={kind:"select-option",target:{by:"label",value:"Region"},value:"north"};
 const visible={kind:"assert-visible",target:{by:"role",role:"button",name:"Submit details"}};
 const valid=draft(radio,select,visible);
 assert.ok(checkCapabilityDraft(valid,c.expected,base).passed);
 assert.ok(auditCapabilityIdentity(c.id,valid).passed);
 assert.equal(auditCapabilityIdentity(c.id,draft({...radio,target:{by:"text",value:"Express delivery"}},select,visible)).passed,false);
 assert.equal(auditCapabilityIdentity(c.id,draft({...radio,target:{by:"role",role:"checkbox",name:"Express delivery"}},select,visible)).passed,false);
});
test("C17 rejects the observed link label but accepts exact link text",()=>{
 const click={kind:"click",target:{by:"text",value:"Open details page"}};
 const url={kind:"assert-url",expected:"/next?view=details#summary"};
 const visible={kind:"assert-visible",target:{by:"text",value:"Details ready"}};
 assert.ok(auditCapabilityIdentity("C17",draft(click,url,visible)).passed);
 assert.equal(auditCapabilityIdentity("C17",draft({...click,target:{by:"label",value:"Open details page"}},url,visible)).passed,false);
});
test("C18 accepts item-scoped roles without inventing names for later controls",()=>{
 const scope={role:"listitem",text:"Review report"};
 const fill={kind:"fill",target:{by:"label",value:"Task name"},value:"Review report"};
 const add={kind:"click",target:{by:"role",role:"button",name:"Add task"}};
 const complete={kind:"check",target:{by:"role",role:"checkbox",within:scope}};
 const remove={kind:"click",target:{by:"role",role:"button",within:scope}};
 const verify={kind:"assert-text",target:{by:"role",role:"status"},expected:"1 task, 1 completed"};
 const empty={...verify,expected:"0 tasks, 0 completed"};
 const check=(a,b)=>auditCapabilityIdentity("C18",draft(fill,add,a,verify,b,empty)).passed;
 assert.ok(check(complete,remove));
 assert.equal(check({...complete,kind:"click"},remove),false);
 assert.equal(check({...complete,target:{by:"role",role:"checkbox",hasText:"Review report"}},remove),false);
 assert.equal(check(complete,{...remove,target:{...remove.target,name:"Delete"} }),false);
 assert.equal(check(complete,{...remove,target:{...remove.target,within:{...scope,text:"Other task"}}}),false);
});
