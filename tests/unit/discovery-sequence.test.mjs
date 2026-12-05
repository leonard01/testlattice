import {test} from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {newDiscoverySequence,appendDiscoveryCapture,attestDiscoveryClick} from "../../dist/discovery-sequence.js";

const origin="https://example.test";
const observation=(page,state,overrides={})=>({
 source:"guided-dom-observation",siteOrigin:origin,status:"observed",
 pageFingerprint:page.repeat(64),stateFingerprint:state.repeat(64),
 observedAt:"2026-11-29T12:00:00.000Z",...overrides
});
test("relationships reflect ordered captures, not causal actions",()=>{
 const empty=newDiscoverySequence(origin);
 const one=appendDiscoveryCapture(empty,observation("a","b"),1);
 const two=appendDiscoveryCapture(one,observation("a","c"),2);
 const three=appendDiscoveryCapture(two,observation("d","c"),3);
 const repeat=appendDiscoveryCapture(three,observation("d","c"),4);
 assert.equal(empty.captures.length,0);
 assert.equal(repeat.captures.length,4);
 assert.deepEqual(repeat.relationships.map(r=>r.kind),["same-url-structural-change","different-url-observed"]);
 assert.equal(repeat.relationships[0].evidence,"consecutive-human-captures");
 assert.deepEqual(repeat.relationships[0].from,{pageFingerprint:"a".repeat(64),stateFingerprint:"b".repeat(64)});
 assert.equal(repeat.relationships[1].toCapture,3);
});
test("failed or unsaved capture gaps do not create inferred relationships",()=>{
 const one=appendDiscoveryCapture(newDiscoverySequence(origin),observation("a","b"),1);
 const three=appendDiscoveryCapture(one,observation("c","d"),3);
 assert.equal(three.relationships.length,0);
 const four=appendDiscoveryCapture(three,observation("c","e"),4);
 assert.equal(four.relationships.length,1);
 assert.equal(four.relationships[0].fromCapture,3);
});
test("rejects cross-origin, invalid, unavailable and out-of-order evidence",()=>{
 const one=appendDiscoveryCapture(newDiscoverySequence(origin),observation("a","b"),1);
 for(const report of [
  observation("a","c",{siteOrigin:"https://elsewhere.test"}),
  observation("a","c",{status:"blocked"}),
  observation("a","c",{source:"read-only-dom-observation"}),
  observation("a","c",{stateFingerprint:"invalid"})
 ])assert.throws(()=>appendDiscoveryCapture(one,report,2));
 assert.throws(()=>appendDiscoveryCapture(one,observation("a","c"),1));
 assert.throws(()=>appendDiscoveryCapture(one,observation("a","c"),21));
});

test("attestation requires exact unique visible enabled control in the preceding state",()=>{
 const name="Open filters";
 const nameFingerprint=createHash("sha256").update(origin+"\0"+name).digest("hex");
 const control={index:1,kind:"button",visible:true,disabled:false,nameFingerprint};
 const before=observation("a","b",{controls:[control]});
 const two=appendDiscoveryCapture(appendDiscoveryCapture(newDiscoverySequence(origin),before,1),observation("a","c"),2);
 const confirmed=attestDiscoveryClick(two,before,1,2,name);
 assert.deepEqual(confirmed.relationships[0].interaction,{kind:"click",controlIndex:1,controlKind:"button",nameFingerprint,provenance:"tester-attested"});
 assert.ok(!JSON.stringify(confirmed).includes(name));
 assert.equal(two.relationships[0].interaction,undefined);
 for(const invalid of [
  {...before,controls:[control,{...control,index:2}]},
  {...before,controls:[{...control,visible:false}]},
  {...before,controls:[{...control,disabled:true}]},
  {...before,controls:[{...control,kind:"input"}]},
  {...before,stateFingerprint:"d".repeat(64)}
 ])assert.throws(()=>attestDiscoveryClick(two,invalid,1,2,name));
 assert.throws(()=>attestDiscoveryClick(two,before,1,2,"Wrong"));
 assert.throws(()=>attestDiscoveryClick(two,before,1,3,name));
 assert.throws(()=>attestDiscoveryClick(confirmed,before,1,2,name));
});
