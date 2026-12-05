import {test} from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {createClickInterval} from "../../dist/guided-click-recorder.js";
import {newDiscoverySequence,appendDiscoveryCapture,attachRecordedClick,confirmRecordedClick} from "../../dist/discovery-sequence.js";
const hash=s=>createHash("sha256").update(s).digest("hex");
const siteOrigin="https://example.test",url=siteOrigin+"/",name="Open panel";
const observedAt=new Date().toISOString();
const control={index:0,visible:true,disabled:false,kind:"button",nameFingerprint:hash(siteOrigin+"\0"+name)};
const before={source:"guided-dom-observation",siteOrigin,pageFingerprint:hash(url),stateFingerprint:hash("before"),status:"observed",observedAt,controls:[control]};
const event={kind:"click",controlKind:"button",name};
test("click recorder bounds evidence to a single matching click within the capture interval",()=>{
 const r=createClickInterval();
 r.receive(url,event);assert.equal(r.take(),undefined);
 r.arm(before);r.receive(url,event);const candidate=r.take();
 assert.equal(candidate.provenance,"browser-reported-click");
 assert.equal(candidate.nameFingerprint,control.nameFingerprint);
 assert.ok(!JSON.stringify(candidate).includes(name));
 assert.equal(r.take(),undefined);
 for(const [state,events] of [
  [before,[[url,event],[url,event]]],
  [before,[[url,{kind:"other"}],[url,event]]],
  [before,[[url,event],[url,{kind:"other"}]]],
  [before,[[siteOrigin+"/other",event]]],
  [{...before,status:"partial"},[[url,event]]],
  [{...before,controls:[control,{...control,index:1}]},[[url,event]]]
 ]){
  r.arm(state);for(const [source,payload] of events)r.receive(source,payload);
  assert.equal(r.take(),undefined);
 }
 const after={...before,stateFingerprint:hash("after")};
 const seq=appendDiscoveryCapture(appendDiscoveryCapture(newDiscoverySequence(siteOrigin),before,1),after,2);
 const recorded=attachRecordedClick(seq,before,2,candidate);
 assert.equal(recorded.relationships[0].interaction,undefined);
 assert.equal(recorded.relationships[0].recordedClick.provenance,"browser-reported-click");
 assert.throws(()=>confirmRecordedClick(recorded,before,1,3));
 const confirmed=confirmRecordedClick(recorded,before,1,2);
 assert.equal(confirmed.relationships[0].interaction.provenance,"tester-attested");
 assert.throws(()=>confirmRecordedClick(confirmed,before,1,2));
});
