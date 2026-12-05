import {test} from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {mkdtemp,mkdir,writeFile,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {readDiscoveryKnowledge,updateDiscoveryName} from "../../dist/discovery-knowledge.js";

const hash=v=>createHash("sha256").update(v).digest("hex");
test("knowledge reader validates scope and relationships and strips arbitrary stored fields",async()=>{
 const root=await mkdtemp(join(tmpdir(),"discovery-knowledge-"));
 const origin="https://example.test",url=origin+"/",pageFingerprint=hash(url),stateFingerprint=hash("before");
 const dir=join(root,"application-discovery",hash(origin));
 const sequences=join(root,"application-discovery-sequences",hash(origin));
 const nameFingerprint=hash(origin+"\0Continue");
 const before={schemaVersion:1,source:"guided-dom-observation",siteOrigin:origin,requestedPageFingerprint:pageFingerprint,pageFingerprint,stateFingerprint,
   status:"observed",observedAt:"2026-11-29T12:00:00.000Z",scannedNodes:10,
   controls:[{index:0,kind:"button",visible:true,disabled:false,editable:false,nameFingerprint,rawName:"PRIVATE_RAW_LABEL"}],
   privateData:"PRIVATE_ROOT"};
 const after={...before,stateFingerprint:hash("after"),controls:[]};
 const ref=r=>({pageFingerprint:r.pageFingerprint,stateFingerprint:r.stateFingerprint});
 const writeObservation=async r=>writeFile(join(dir,r.pageFingerprint+"-guided-"+r.stateFingerprint+".json"),JSON.stringify(r));
 const evidenceId="aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
 const edge={from:ref(before),to:ref(after),fromCapture:1,toCapture:2,kind:"same-url-structural-change",evidence:"consecutive-human-captures",
   interaction:{kind:"click",controlIndex:0,controlKind:"button",nameFingerprint,provenance:"tester-attested",rawName:"PRIVATE_RAW_LABEL"}};
 try{
  await mkdir(dir,{recursive:true});await mkdir(sequences,{recursive:true});
  await writeObservation(before);await writeObservation(after);
  await writeObservation({...before,stateFingerprint:hash("wrong-origin"),siteOrigin:"https://other.test"});
  await writeFile(join(dir,hash("malformed")+".json"),"{bad json");
  await writeFile(join(sequences,evidenceId+".json"),JSON.stringify({schemaVersion:1,source:"guided-capture-order",siteOrigin:origin,evidenceId,
   captures:[{...ref(before),capture:1,status:"observed",observedAt:before.observedAt},{...ref(after),capture:2,status:"observed",observedAt:after.observedAt}],
   relationships:[edge,{...edge,to:{...edge.to,stateFingerprint:hash("missing")}}]}));
  const result=await readDiscoveryKnowledge(root,url);
  assert.equal(result.states.length,2);
  assert.equal(result.invalid,2);
  assert.equal(result.unavailableRelationships,1);
  assert.equal(result.relationships.length,1);
  assert.equal(result.relationships[0].interaction.provenance,"tester-attested");
  assert.ok(result.states.every(v=>v.entryPage));
  assert.ok(!JSON.stringify(result).includes("PRIVATE_"));
  assert.equal((await readDiscoveryKnowledge(root,"https://other.test/")).states.length,0);
 }finally{await rm(root,{recursive:true,force:true});}
});

test("approved names require an exact captured fingerprint and explicit consent, and can be removed",async()=>{
 const root=await mkdtemp(join(tmpdir(),"discovery-names-"));
 const origin="https://example.test",url=origin+"/",pageFingerprint=hash(url),stateFingerprint=hash("state");
 const dir=join(root,"application-discovery",hash(origin));
 const nameFingerprint=hash(origin+"\0Continue");
 const state={schemaVersion:1,source:"read-only-dom-observation",siteOrigin:origin,requestedPageFingerprint:pageFingerprint,pageFingerprint,stateFingerprint,
   status:"observed",observedAt:"2026-11-29T12:00:00.000Z",scannedNodes:10,
   controls:[{index:0,kind:"button",visible:true,disabled:false,editable:false,nameFingerprint}]};
 const input={stateId:pageFingerprint,stateFingerprint,controlIndex:0,name:"Continue",confirmed:true};
 try{
  await mkdir(dir,{recursive:true});
  const path=join(dir,pageFingerprint+".json");
  await writeFile(path,JSON.stringify(state));
  assert.deepEqual((await readDiscoveryKnowledge(root,url)).states[0].approvedNames,[]);
  for(const wrong of [{...input,confirmed:false},{...input,name:"Wrong"},{...input,controlIndex:1},{...input,stateFingerprint:hash("wrong")},{...input,name:"private@example.test"}])
   await assert.rejects(()=>updateDiscoveryName(root,url,wrong));
  await assert.rejects(()=>updateDiscoveryName(root,"https://other.test/",input));
  const saved=await updateDiscoveryName(root,url,input);
  assert.equal(saved.approvedNames[0].name,"Continue");
  assert.equal(saved.approvedNames[0].provenance,"tester-approved-name");
  assert.equal((await readDiscoveryKnowledge(root,url)).states[0].approvedNames.length,1);
  await writeFile(path,JSON.stringify({...state,stateFingerprint:hash("new state")}));
  const stale=await readDiscoveryKnowledge(root,url);
  assert.equal(stale.states[0].approvedNames.length,0);
  assert.equal(stale.unavailableNames,1);
  await assert.rejects(()=>updateDiscoveryName(root,url,input));
  await writeFile(path,JSON.stringify(state));
  await updateDiscoveryName(root,url,{...input,name:null});
  assert.deepEqual((await readDiscoveryKnowledge(root,url)).states[0].approvedNames,[]);
 }finally{await rm(root,{recursive:true,force:true});}
});
