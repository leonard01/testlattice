import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
const domain=JSON.parse(readFileSync(new URL("../capabilities/web-domain.json",import.meta.url),"utf8"));
const unique=(items,key)=>assert.equal(new Set(items.map(x=>x[key])).size,items.length);
test("web domain inventory has unique entries and explicit fixture disposition",()=>{
 for(const [items,key,count] of [[domain.tags,"tag",113],[domain.inputs,"type",22],[domain.widgets,"id",30],[domain.capabilities,"id",132]]){
 assert.ok(items.length>=count);unique(items,key);
 assert.ok(items.every(item=>typeof item.fixture==="string"&&item.fixture.length>0));
 }
 assert.ok(domain.tags.every(item=>["testable","indirect-or-structural"].includes(item.disposition)));
 assert.ok(domain.inputs.every(item=>["testable","indirect-or-structural"].includes(item.disposition)));
 assert.ok(domain.capabilities.every(item=>domain.statusVocabulary.includes(item.agentStatus)));
});
test("all input type variants are enumerated including noninteractive and file inputs",()=>{
 const expected="hidden text search tel url email password date month week time datetime-local number range color checkbox radio file submit image reset button".split(" ");
 assert.deepEqual(domain.inputs.map(x=>x.type).sort(),expected.sort());
});
test("new implementation capabilities cannot silently fall outside the inventory",()=>{
 const matrix=JSON.parse(readFileSync(new URL("../capabilities/matrix.json",import.meta.url),"utf8"));
 const mapping={navigate:"navigate",click:"click",hover:"hover",fill:"fill",check:"check",uncheck:"uncheck","select-option":"select-one",press:"press-key","assert-visible":"visible","assert-text":"text-exact","assert-count":"count","assert-url":"url"};
 const known=new Set(domain.capabilities.map(c=>c.id));
 for(const action of matrix.actions)assert.ok(known.has(mapping[action.id]),action.id);
});
