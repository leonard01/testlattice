import {demonstrations} from "./discovery-benchmark-site.mjs";
import {createGuidedDiscovery} from "../dist/guided-discovery.js";
import {updateDiscoveryNames,readDiscoveryKnowledge} from "../dist/discovery-knowledge.js";

// This module never imports test requirements, expected actions or an oracle.
export async function seedDiscoveryBenchmark(workspace,origin,browser){
 const guided=createGuidedDiscovery(workspace,browser);
 for(const demo of demonstrations){
  const base=origin+demo.entry;
  const {id}=await guided.start(base);
  try{
   const page=browser.contexts().flatMap(c=>c.pages()).find(p=>p.url()===base);
   if(!page)throw Error("Missing guided browser");
   async function capture(){
    const result=await guided.capture(id,true);
    if(!result.saved||!result.sequenceSaved||result.discovery.status!=="observed"||!result.nameReview)throw Error("Incomplete demonstration capture");
    const {stateId,stateFingerprint,candidates}=result.nameReview;
    await updateDiscoveryNames(workspace,base,{stateId,stateFingerprint,confirmed:true,edits:candidates.map(c=>({controlIndex:c.controlIndex,name:c.name}))});
    return result;
   }
   await capture();
   for(const name of demo.clicks){
    const target=page.getByRole("button",{name,exact:true}).or(page.getByRole("link",{name,exact:true}));
    if(await target.count()!==1)throw Error("Demonstration control is ambiguous");
    await target.click();
    await page.waitForLoadState("domcontentloaded");
    const result=await capture();
    if(!result.attestation)throw Error("Missing demonstration transition");
    await guided.attest(id,result.attestation.fromCapture,result.attestation.toCapture,name);
   }
  }finally{await guided.close(id);}
 }
 const knowledge=await readDiscoveryKnowledge(workspace,origin+"/orders");
 if(knowledge.invalid||knowledge.truncated||knowledge.unavailableRelationships||knowledge.unavailableNames||
    knowledge.validSequences!==demonstrations.length||knowledge.relationships.length!==6||
    knowledge.relationships.some(r=>!r.interaction))throw Error("Incomplete seeded knowledge");
 return {source:"scripted synthetic guided browser demonstrations",sequences:knowledge.validSequences,states:knowledge.states.length,
  relationships:knowledge.relationships.length,approvedNames:knowledge.states.reduce((n,s)=>n+s.approvedNames.length,0)};
}
