import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {extendedCapabilityCases} from "../../scripts/extended-capability-generation-cases.mjs";
import {capabilityCases,checkCapabilityDraft} from "../../scripts/capability-generation-cases.mjs";
const matrix=JSON.parse(readFileSync(new URL("../capabilities/matrix.json",import.meta.url),"utf8"));
const base="http://127.0.0.1:3200/";
const draft=(...actions)=>({steps:actions.map(action=>({action}))});
const get=id=>extendedCapabilityCases.find(c=>c.id===id);
test("extended catalogue accounts for every supported key and preserves original cases",()=>{
 assert.equal(extendedCapabilityCases.length,22);
 assert.equal(new Set([...capabilityCases,...extendedCapabilityCases].map(c=>c.id)).size,40);
 assert.deepEqual(extendedCapabilityCases.filter(c=>c.id.startsWith("K")).map(c=>c.expected[0].key),matrix.keys);
 assert.ok(extendedCapabilityCases.every(c=>c.mode==="local"&&c.fixturePath.startsWith("/")&&c.instructions&&c.expected.length));
});
test("keyboard generation check rejects wrong key, field and changed assertion",()=>{
 const c=get("K01");
 const press={kind:"press",target:{by:"label",value:"Keyboard field"},key:"Enter"};
 const verify={kind:"assert-text",expected:"Enter",match:"exact"};
 assert.ok(checkCapabilityDraft(draft(press,verify),c.expected,base).passed);
 assert.equal(checkCapabilityDraft(draft({...press,key:"Tab"},verify),c.expected,base).passed,false);
 assert.equal(checkCapabilityDraft(draft({...press,target:{by:"label",value:"Notes"}},verify),c.expected,base).passed,false);
 assert.equal(checkCapabilityDraft(draft(press,{...verify,expected:"Tab"}),c.expected,base).passed,false);
});
test("native dropdown preserves exact option value, custom dropdown requires its separate click",()=>{
 const native=get("X02"),custom=get("X03");
 const select={kind:"select-option",target:{by:"label",value:"Native single selection"},value:"g"};
 const verify={kind:"assert-text",expected:"single-select: g"};
 assert.ok(checkCapabilityDraft(draft(select,verify),native.expected,base).passed);
 assert.equal(checkCapabilityDraft(draft({...select,value:"Green"},verify),native.expected,base).passed,false);
 const open={kind:"click",target:{by:"role",role:"combobox",name:"Choose plan"}};
 const choice={kind:"click",target:{by:"text",value:"Professional"}};
 const status={kind:"assert-text",expected:"Selected plan: Professional"};
 assert.ok(checkCapabilityDraft(draft(open,choice,status),custom.expected,base).passed);
 assert.equal(checkCapabilityDraft(draft({kind:"select-option",target:open.target,value:"Professional"},status),custom.expected,base).passed,false);
});
test("direct navigation requires requested origin, path, query and fragment",()=>{
 const c=get("X08");
 const nav={kind:"navigate",url:"/next?view=details#summary"};
 const verify={kind:"assert-url",expected:nav.url};
 const visible={kind:"assert-visible",target:{by:"text",value:"Details ready"}};
 assert.ok(checkCapabilityDraft(draft(nav,verify,visible),c.expected,base).passed);
 assert.equal(checkCapabilityDraft(draft({...nav,url:"https://example.com/next?view=details#summary"},verify,visible),c.expected,base).passed,false);
 assert.equal(checkCapabilityDraft(draft({...nav,url:"/next?view=details"},verify,visible),c.expected,base).passed,false);
});
test("scoped checkbox operations preserve container identity in both actions",()=>{
 const c=get("X07");
 const target={by:"role",role:"checkbox",name:"Complete project",within:{role:"listitem",text:"Project Beta"}};
 const check={kind:"check",target},uncheck={kind:"uncheck",target};
 const visible={kind:"assert-visible",target:{by:"text",value:"Project Beta"}};
 assert.ok(checkCapabilityDraft(draft(check,uncheck,visible),c.expected,base).passed);
 assert.equal(checkCapabilityDraft(draft(check,{...uncheck,target:{...target,within:{role:"listitem",text:"Project Alpha"}}},visible),c.expected,base).passed,false);
});
